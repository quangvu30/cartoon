/**
 * assemble — place traced part drawings onto the traced overview (front view) and emit a
 * skinned vector rig.
 *
 *   node src/trace/assemble.js src/trace/configs/cuu.assemble.json
 *
 * 1. Joints: named from the overview's detected markers, mirrored/averaged about the measured
 *    symmetry axis, mapped to rig space (axis / ground / height from the config).
 * 2. Fit each piece (similarity: scale, rotation, translation) part-local -> overview px:
 *      markers            Procrustes on the part's pivot dots -> overview joints, then refined
 *      chamfer_symmetric  grid + pattern search, axis-locked (tx from symmetry, no rotation)
 *    Refinement minimises truncated chamfer distance of the part's ink to the overview ink, so
 *    parts that are hidden in the overview (body behind head/arms) don't pull the fit.
 * 3. Rig: bones from joints, skinned_parts with ramps (elbow/knee/wrist/ankle, chest, ears),
 *    automatic IK bend direction, mirrored right side.
 * 4. Fidelity: silhouette IoU + ink chamfer of the assembled rest pose vs the overview.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { Resvg } from '@resvg/resvg-js';
import { distanceTo, newMask } from './raster.js';
import { parsePath, serializePath } from '../core/skinned_renderer.js';
import { evaluateFrame } from '../core/evaluator.js';
import { renderRigCharacter } from '../core/character_renderer.js';
import { transformPoint } from '../core/ik.js';

const cfgPath = process.argv[2];
const mark = (label) => console.log(`[mem] ${label}: rss=${Math.round(process.memoryUsage().rss / 1048576)}MB`);
const cfg = JSON.parse(await fs.readFile(cfgPath, 'utf8'));
const TR = cfg.trace;
const OUT = cfg.out;
await fs.mkdir(OUT, { recursive: true });

const readJson = async (f) => JSON.parse(await fs.readFile(f, 'utf8'));
async function loadMaskPng(file) {
  const { data, info } = await sharp(file).greyscale().raw().toBuffer({ resolveWithObject: true });
  const m = newMask(info.width, info.height);
  for (let i = 0; i < m.d.length; i++) m.d[i] = data[i] < 128 ? 1 : 0;
  return m;
}

// ---------------------------------------------------------------------------
// Overview + rig space
// ---------------------------------------------------------------------------
const view = await readJson(path.join(TR, cfg.view, 'data.json'));
const U = view.upscale;
const viewInk = await loadMaskPng(path.join(TR, cfg.view, '05_ink.png'));
const viewSil = await loadMaskPng(path.join(TR, cfg.view, '06_silhouette.png'));
const viewDT = distanceTo(viewInk); // in 2x px
const AX = view.symmetry.axis_x;
const [, sTop, , sBot] = view.silhouette.bbox;
const K = cfg.rig.height / (sBot - sTop);
const toRig = ([x, y]) => [cfg.rig.axis + (x - AX) * K, cfg.rig.ground + (y - sBot) * K];
const fromRig = ([x, y]) => [AX + (x - cfg.rig.axis) / K, sBot + (y - cfg.rig.ground) / K];

const mirrorX = (p) => [2 * AX - p[0], p[1]];
const J = {};
for (const [name, idx] of Object.entries(cfg.joints)) {
  const j = view.joints[idx];
  if (!j) throw new Error(`joint ${name}: index ${idx} not found`);
  J[name] = [j.x, j.y];
}
// symmetrise pairs, centre singles
for (const name of Object.keys(J)) {
  if (name.endsWith('_left')) {
    const r = name.replace(/_left$/, '_right');
    if (!J[r]) continue;
    const L = J[name];
    const R = mirrorX(J[r]);
    const avg = [(L[0] + R[0]) / 2, (L[1] + R[1]) / 2];
    J[name] = avg;
    J[r] = mirrorX(avg);
  } else if (!name.endsWith('_right')) {
    J[name] = [AX, J[name][1]];
  }
}

// ---------------------------------------------------------------------------
// Similarity transforms
// ---------------------------------------------------------------------------
const apply = (T, p) => {
  const c = Math.cos(T.th);
  const s = Math.sin(T.th);
  return [T.s * (c * p[0] - s * p[1]) + T.tx, T.s * (s * p[0] + c * p[1]) + T.ty];
};

function procrustes(src, dst) {
  const n = src.length;
  const ma = [src.reduce((a, p) => a + p[0], 0) / n, src.reduce((a, p) => a + p[1], 0) / n];
  const mb = [dst.reduce((a, p) => a + p[0], 0) / n, dst.reduce((a, p) => a + p[1], 0) / n];
  let re = 0;
  let im = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const ax = src[i][0] - ma[0];
    const ay = src[i][1] - ma[1];
    const bx = dst[i][0] - mb[0];
    const by = dst[i][1] - mb[1];
    re += bx * ax + by * ay;
    im += by * ax - bx * ay;
    den += ax * ax + ay * ay;
  }
  const s = Math.hypot(re, im) / den;
  const th = Math.atan2(im, re);
  const T = { s, th, tx: 0, ty: 0 };
  const q = apply(T, ma);
  return { s, th, tx: mb[0] - q[0], ty: mb[1] - q[1] };
}

const TAU = 4; // truncation (overview px)
function chamferCost(T, pts, markers = []) {
  let c = 0;
  for (const p of pts) {
    const q = apply(T, p);
    const X = Math.round(q[0] * U);
    const Y = Math.round(q[1] * U);
    const d = X < 0 || Y < 0 || X >= viewInk.w || Y >= viewInk.h ? TAU : Math.min(TAU, viewDT[Y * viewInk.w + X] / U);
    c += d;
  }
  c /= Math.max(1, pts.length);
  if (markers.length) {
    let m = 0;
    for (const [src, dst] of markers) {
      const q = apply(T, src);
      m += Math.hypot(q[0] - dst[0], q[1] - dst[1]);
    }
    c += 0.5 * (m / markers.length) / TAU;
  }
  return c;
}

function patternSearch(T0, cost, { free = ['s', 'th', 'tx', 'ty'], steps = { s: 0.03, th: 0.03, tx: 3, ty: 3 }, minStep = 0.02 } = {}) {
  let T = { ...T0 };
  let best = cost(T);
  const st = { ...steps };
  let iter = 0;
  while (iter++ < 2000) {
    let improved = false;
    for (const k of free) {
      for (const sgn of [1, -1]) {
        const C = { ...T, [k]: T[k] + sgn * st[k] };
        const v = cost(C);
        if (v < best - 1e-9) { best = v; T = C; improved = true; }
      }
    }
    if (!improved) {
      let all = true;
      for (const k of free) { st[k] /= 2; if (st[k] > minStep * steps[k]) all = false; }
      if (all) break;
    }
  }
  return { T, cost: best };
}

async function partInkPoints(dir, filter = null, every = 2) {
  const m = await loadMaskPng(path.join(dir, '05_ink.png'));
  const pts = [];
  for (let y = 0; y < m.h; y += every) for (let x = 0; x < m.w; x += every) {
    if (!m.d[y * m.w + x]) continue;
    const p = [(x + 0.5) / U, (y + 0.5) / U];
    if (!filter || filter(p)) pts.push(p);
  }
  return pts;
}

// ---------------------------------------------------------------------------
// Fit pieces
// ---------------------------------------------------------------------------
const fits = {};
for (const [name, spec] of Object.entries(cfg.pieces)) {
  if (spec.mirror_of) continue;
  const dir = path.join(TR, spec.source);
  const data = await readJson(path.join(dir, 'data.json'));
  const pAx = data.symmetry?.axis_x ?? (data.silhouette.bbox[0] + data.silhouette.bbox[2]) / 2;
  const half = spec.half === 'left' ? (p) => p[0] <= pAx + 2 : spec.half === 'right' ? (p) => p[0] >= pAx - 2 : null;
  const pts = await partInkPoints(dir, half);
  let res;
  if (spec.fit === 'markers') {
    const pairs = Object.entries(spec.markers).map(([i, jn]) => [[data.joints[i].x, data.joints[i].y], J[jn]]);
    const T0 = procrustes(pairs.map((p) => p[0]), pairs.map((p) => p[1]));
    res = patternSearch(T0, (T) => chamferCost(T, pts, pairs), { steps: { s: 0.04, th: 0.05, tx: 4, ty: 4 } });
    res.init = T0;
    res.marker_err = pairs.map(([a, b]) => Number(Math.hypot(apply(res.T, a)[0] - b[0], apply(res.T, a)[1] - b[1]).toFixed(2)));
  } else {
    // axis-locked: part axis -> overview axis, no rotation; grid over scale & vertical offset
    const [, pTop, , pBot] = data.silhouette.bbox;
    const lock = (s, ty) => ({ s, th: 0, tx: AX - s * pAx, ty });
    let best = { cost: Infinity };
    const [s0, s1] = spec.scale_range;
    for (let s = s0; s <= s1 + 1e-9; s += 0.03) {
      let tys = [];
      if (spec.top_align) {
        for (let dy = -10; dy <= 40; dy += 2) tys.push(sTop + dy - s * pTop);
      } else {
        const [a, b] = spec.center_between.map((n) => J[n][1]);
        const pc = (pTop + pBot) / 2;
        for (let cy = Math.min(a, b); cy <= Math.max(a, b) + 30; cy += 3) tys.push(cy - s * pc);
      }
      for (const ty of tys) {
        const T = lock(s, ty);
        const c = chamferCost(T, pts);
        if (c < best.cost) best = { cost: c, T };
      }
    }
    const cost = (T) => chamferCost(lock(T.s, T.ty), pts);
    const r = patternSearch(best.T, cost, { free: ['s', 'ty'], steps: { s: 0.02, ty: 2 } });
    res = { T: lock(r.T.s, r.T.ty), cost: r.cost, init: best.T };
  }
  fits[name] = { ...res, source: spec.source, data, dir, pAx, half: spec.half ?? null };
  console.log(`[fit] ${name.padEnd(9)} s=${res.T.s.toFixed(3)} rot=${(res.T.th * 180 / Math.PI).toFixed(1)}° cost=${res.cost.toFixed(3)}${res.marker_err ? ` marker_err=${res.marker_err.join('/')}` : ''}`);
}

mark('fits done');
// ---------------------------------------------------------------------------
// Rig
// ---------------------------------------------------------------------------
const R = Object.fromEntries(Object.entries(J).map(([k, v]) => [k, toRig(v)]));
const rr = (p) => [Number(p[0].toFixed(2)), Number(p[1].toFixed(2))];
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const mirrorRig = (p) => [2 * cfg.rig.axis - p[0], p[1]];
R.chest = lerp(R.pelvis, R.neck, 0.55);

// Ear roots from the head piece's off-axis regions
const headFit = fits.head;
const earRegions = headFit.data.regions
  .filter((r) => r.area_px > 150 && Math.abs(r.centroid[0] - headFit.pAx) > 0.55 * (headFit.data.silhouette.bbox[2] - headFit.pAx))
  .sort((a, b) => a.centroid[0] - b.centroid[0]);
const pieceToRig = (fit, p) => toRig(apply(fit.T, p));
let ear = null;
if (earRegions.length >= 2) {
  const L = earRegions[0];
  const root = pieceToRig(headFit, [L.bbox[2], L.centroid[1]]);
  const tip = pieceToRig(headFit, L.centroid);
  const hh = Math.abs(pieceToRig(headFit, [0, L.bbox[3]])[1] - pieceToRig(headFit, [0, L.bbox[1]])[1]) / 2;
  ear = { root, tip, hh, regions: [L, earRegions[earRegions.length - 1]] };
}

const bones = {
  body_root: { parent: null, pivot: [cfg.rig.axis, cfg.rig.ground], part: null },
  torso: { parent: 'body_root', pivot: rr(R.pelvis), part: null },
  chest: { parent: 'torso', pivot: rr(R.chest), part: null },
  head: { parent: 'chest', pivot: rr(R.neck), part: null },
  hair_tuft: { parent: 'head', pivot: rr(R.hair_root), part: null },
};
if (ear) {
  bones.ear_left = { parent: 'head', pivot: rr(ear.root), part: null };
  bones.ear_right = { parent: 'head', pivot: rr(mirrorRig(ear.root)), part: null };
}
for (const side of ['left', 'right']) {
  bones[`arm_${side}_upper`] = { parent: 'chest', pivot: rr(R[`shoulder_${side}`]), part: null };
  bones[`arm_${side}_forearm`] = { parent: `arm_${side}_upper`, pivot: rr(R[`elbow_${side}`]), part: null };
  bones[`hand_${side}`] = { parent: `arm_${side}_forearm`, pivot: rr(R[`wrist_${side}`]), part: null };
  bones[`leg_${side}_upper`] = { parent: 'torso', pivot: rr(R[`hip_${side}`]), part: null };
  bones[`leg_${side}_lower`] = { parent: `leg_${side}_upper`, pivot: rr(R[`knee_${side}`]), part: null };
  bones[`foot_${side}`] = { parent: `leg_${side}_lower`, pivot: rr(R[`ankle_${side}`]), part: null };
}

const norm = (v) => {
  const l = Math.hypot(v[0], v[1]) || 1;
  return [v[0] / l, v[1] / l];
};
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];

/** Transform a traced path (part-local px) into rig space, optionally mirrored. */
function pathToRig(d, fit, mirror = false) {
  const cmds = parsePath(d).map((c) => ({ cmd: c.cmd, pts: c.pts.map((p) => {
    const q = pieceToRig(fit, p);
    return mirror ? mirrorRig(q) : q;
  }) }));
  return serializePath(cmds, 2);
}

function layersFor(fit, mirror = false) {
  const d = fit.data;
  const layers = [];
  for (const r of d.regions) layers.push({ role: 'region', d: pathToRig(r.d, fit, mirror), fill: r.color });
  if (d.ink.weak.d) layers.push({ role: 'ink_weak', d: pathToRig(d.ink.weak.d, fit, mirror), fill: d.ink.weak.color, fill_rule: 'evenodd' });
  if (d.ink.strong.d) layers.push({ role: 'ink_strong', d: pathToRig(d.ink.strong.d, fit, mirror), fill: d.ink.strong.color, fill_rule: 'evenodd' });
  return layers;
}

function halfClip(fit, mirror) {
  const [x0, y0, x1, y1] = fit.data.silhouette.bbox;
  const ax = fit.pAx;
  const pts = fit.half === 'left'
    ? [[x0 - 6, y0 - 6], [ax, y0 - 6], [ax, y1 + 6], [x0 - 6, y1 + 6]]
    : [[ax, y0 - 6], [x1 + 6, y0 - 6], [x1 + 6, y1 + 6], [ax, y1 + 6]];
  const q = pts.map((p) => {
    const r = pieceToRig(fit, p);
    return mirror ? mirrorRig(r) : r;
  });
  return { d: `M ${q.map((p) => `${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join(' L ')} Z` };
}

mark('bones done');
const skinned = {};
skinned.body = {
  base: 'torso',
  ramps: [{ bone: 'chest', at: rr(R.chest), dir: [0, -1], half: Math.round(0.35 * Math.hypot(...sub(R.neck, R.pelvis))) }],
  layers: layersFor(fits.body),
};
// ear ramps move only the ear regions + the ink layers, so the wool/face fills never tear
const headLayers = layersFor(fits.head);
const earLayerIdx = (reg) => headFit.data.regions.indexOf(reg);
const inkIdx = headLayers.map((l, i) => (l.role === 'region' ? -1 : i)).filter((i) => i >= 0);
skinned.head = {
  base: 'head',
  ramps: ear ? [
    { bone: 'ear_left', at: rr(ear.root), dir: rr(norm(sub(ear.tip, ear.root))), half: 6, perp_half: Math.round(ear.hh + 4), perp_fall: 8, layers: [earLayerIdx(ear.regions[0]), ...inkIdx] },
    { bone: 'ear_right', at: rr(mirrorRig(ear.root)), dir: rr(norm(sub(mirrorRig(ear.tip), mirrorRig(ear.root)))), half: 6, perp_half: Math.round(ear.hh + 4), perp_fall: 8, layers: [earLayerIdx(ear.regions[1]), ...inkIdx] },
  ] : [],
  layers: headLayers,
};
const limbRamps = (a, b, c, lower, end, hLow = 9, hEnd = 4) => [
  { bone: lower, at: rr(b), dir: rr(norm(sub(c, a))), half: hLow },
  { bone: end, at: rr(c), dir: rr(norm(sub(c, b))), half: hEnd },
];
for (const side of ['left', 'right']) {
  const mirror = side === 'right';
  const armFit = fits.arm_left;
  skinned[`arm_${side}`] = {
    base: `arm_${side}_upper`,
    ramps: limbRamps(R[`shoulder_${side}`], R[`elbow_${side}`], R[`wrist_${side}`], `arm_${side}_forearm`, `hand_${side}`),
    layers: layersFor(armFit, mirror),
  };
  const legFit = fits.leg_left;
  skinned[`leg_${side}`] = {
    base: `leg_${side}_upper`,
    ramps: limbRamps(R[`hip_${side}`], R[`knee_${side}`], R[`ankle_${side}`], `leg_${side}_lower`, `foot_${side}`, 8, 5),
    clip: legFit.half ? halfClip(legFit, mirror) : undefined,
    layers: layersFor(legFit, mirror),
  };
}

mark('skinned layers built');
const rig = {
  version: '3.0-traced',
  character_id: cfg.character,
  view: cfg.view,
  canvas: { width: cfg.rig.canvas[0], height: cfg.rig.canvas[1], viewBox: `0 0 ${cfg.rig.canvas[0]} ${cfg.rig.canvas[1]}`, background: 'transparent' },
  root: 'body_root',
  default_z_order: cfg.z_order,
  front_z_order: cfg.front_z_order,
  bones,
  skinned_parts: skinned,
  ik_chains: {},
  anchors: {},
  source: { trace: TR, overview: cfg.view, scale_overview_to_rig: Number(K.toFixed(4)) },
};

// IK bend directions: pick the sign that reproduces the rest elbow/knee
const chains = [
  ['left_arm', 'arm_left_upper', 'arm_left_forearm', 'hand_left'],
  ['right_arm', 'arm_right_upper', 'arm_right_forearm', 'hand_right'],
  ['left_leg', 'leg_left_upper', 'leg_left_lower', 'foot_left'],
  ['right_leg', 'leg_right_upper', 'leg_right_lower', 'foot_right'],
];
for (const [name, upper, lower, eff] of chains) {
  let best = null;
  for (const bend of [1, -1]) {
    rig.ik_chains[name] = { upper, lower, effector: eff, bend_dir: bend };
    const target = rig.bones[eff].pivot;
    const shifted = [target[0] + (target[0] > cfg.rig.axis ? -10 : 10), target[1] - 10];
    const st = evaluateFrame(rig, { tracks: {}, ik_tracks: { [name]: [{ t: 0, target: shifted, target_space: 'parent', shoulder_shift: [0, 0] }] } }, 0);
    const el = transformPoint(st.worldMatrices[lower], rig.bones[lower].pivot);
    const err = Math.hypot(el[0] - rig.bones[lower].pivot[0], el[1] - rig.bones[lower].pivot[1]);
    if (!best || err < best.err) best = { bend, err };
  }
  rig.ik_chains[name].bend_dir = best.bend;
}
mark('ik bend dirs done');
rig.anchors = {
  hand_left_rest: bones.hand_left.pivot,
  hand_right_rest: bones.hand_right.pivot,
  foot_left_rest: bones.foot_left.pivot,
  foot_right_rest: bones.foot_right.pivot,
  chest_center: rr(R.chest),
  neck: rr(R.neck),
  hair_tip: rr(R.hair_tip),
};

// ---------------------------------------------------------------------------
// Fidelity vs the overview (rest pose, in rig space)
// ---------------------------------------------------------------------------
const W = cfg.rig.canvas[0];
const H = cfg.rig.canvas[1];
const restState = evaluateFrame(rig, { tracks: {}, ik_tracks: {} }, 0);
const recolor = (fn) => ({ ...rig, skinned_parts: Object.fromEntries(Object.entries(rig.skinned_parts).map(([k, p]) => [k, { ...p, layers: p.layers.map(fn).filter(Boolean) }])) });
const svgOf = (r, bg = 'none') => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="100%" height="100%" fill="${bg}"/>${renderRigCharacter(r, {}, restState)}</svg>`;
const raster = (svg) => new Resvg(svg).render();
mark('before silhouette render');
// NOTE: resvg's RenderedImage.pixels is a getter that copies the whole buffer on every access —
// read it once, never inside a per-pixel loop.
const silPx = raster(svgOf(recolor((l) => ({ ...l, fill: '#000' })), '#fff')).pixels;
mark('after silhouette render');
const inkPx = raster(svgOf(recolor((l) => (l.role === 'region' ? null : { ...l, fill: '#000' })), '#fff')).pixels;

mark('after ink render');
// overview masks resampled into rig space
const sampleView = (m, p) => {
  const q = fromRig(p);
  const X = Math.floor(q[0] * U);
  const Y = Math.floor(q[1] * U);
  return X >= 0 && Y >= 0 && X < m.w && Y < m.h ? m.d[Y * m.w + X] : 0;
};
let inter = 0;
let uni = 0;
let inkD = 0;
let inkN = 0;
const diff = new Uint8Array(W * H * 3).fill(255);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const i = y * W + x;
  const a = silPx[4 * i] < 128 ? 1 : 0;
  const b = sampleView(viewSil, [x + 0.5, y + 0.5]);
  if (a && b) inter++;
  if (a || b) uni++;
  const ia = inkPx[4 * i] < 128;
  const ib = sampleView(viewInk, [x + 0.5, y + 0.5]);
  if (ia) {
    const q = fromRig([x + 0.5, y + 0.5]);
    const X = Math.round(q[0] * U);
    const Y = Math.round(q[1] * U);
    if (X >= 0 && Y >= 0 && X < viewInk.w && Y < viewInk.h) { inkD += Math.min(10, viewDT[Y * viewInk.w + X] / U) * K; inkN++; }
  }
  const c = ia && ib ? [40, 40, 40] : ib ? [230, 30, 60] : ia ? [30, 90, 230] : a ? [235, 235, 235] : [255, 255, 255];
  diff.set(c, 3 * i);
}
const fidelity = {
  silhouette_iou: Number((inter / uni).toFixed(4)),
  ink_mean_dist_rig_px: Number((inkD / Math.max(1, inkN)).toFixed(2)),
};
console.log('[fidelity]', JSON.stringify(fidelity));

mark('fidelity done');
// Write rig + reports
rig.fidelity = fidelity;
await fs.writeFile(path.join(OUT, 'rig.json'), JSON.stringify(rig));
await fs.writeFile(path.join(OUT, 'parts.json'), JSON.stringify({}));
await fs.writeFile(path.join(OUT, 'assembly.json'), JSON.stringify({
  overview: { axis_x: AX, silhouette_bbox: view.silhouette.bbox, scale_to_rig: K },
  joints_overview_px: J,
  joints_rig: Object.fromEntries(Object.entries(R).map(([k, v]) => [k, rr(v)])),
  pieces: Object.fromEntries(Object.entries(fits).map(([k, f]) => [k, {
    source: f.source,
    transform: { scale: Number(f.T.s.toFixed(4)), rotation_deg: Number((f.T.th * 180 / Math.PI).toFixed(2)), tx: Number(f.T.tx.toFixed(2)), ty: Number(f.T.ty.toFixed(2)) },
    chamfer_cost: Number(f.cost.toFixed(4)),
    marker_err_px: f.marker_err ?? null,
    half: f.half,
  }])),
  ear: ear && { root: ear.root, tip: ear.tip, hh: ear.hh },
  fidelity,
}, null, 2));
const restSvg = svgOf(rig, '#FBF6EA');
await fs.writeFile(path.join(OUT, 'rest.svg'), restSvg);
await sharp(Buffer.from(raster(restSvg).asPng())).toFile(path.join(OUT, 'rest_preview_0001.png'));
await sharp(Buffer.from(diff), { raw: { width: W, height: H, channels: 3 } }).png().toFile(path.join(OUT, 'assembly_diff.png'));

// Side-by-side: overview crop mapped into rig space | assembled rig
const crop = await sharp(path.join(TR, cfg.view, '01_crop.png')).png().toBuffer();
const tl = toRig([0, 0]);
const cropW = view.box_original_px.w * K;
const cropH = view.box_original_px.h * K;
const refSvg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}"><rect width="100%" height="100%" fill="#FBF6EA"/><image x="${tl[0]}" y="${tl[1]}" width="${cropW}" height="${cropH}" xlink:href="data:image/png;base64,${crop.toString('base64')}"/></svg>`;
const refPng = Buffer.from(raster(refSvg).asPng());
await sharp({ create: { width: W * 3, height: H, channels: 3, background: '#fff' } })
  .composite([
    { input: refPng, left: 0, top: 0 },
    { input: Buffer.from(raster(restSvg).asPng()), left: W, top: 0 },
    { input: await sharp(path.join(OUT, 'assembly_diff.png')).toBuffer(), left: 2 * W, top: 0 },
  ])
  .png()
  .toFile(path.join(OUT, 'assembly_compare.png'));
console.log(`[assemble] wrote ${OUT}/{rig.json,parts.json,assembly.json,rest.svg,rest_preview_0001.png,assembly_diff.png,assembly_compare.png}`);
