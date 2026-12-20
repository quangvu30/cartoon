/**
 * ref2vec — trace a character reference sheet into vector line-art, measured not guessed.
 *
 *   node src/trace/ref2vec.js src/trace/configs/cuu.json [--only=front,head_front]
 *
 * Per crop (views first = overview, then parts = detail):
 *   01 crop (auto-tightened to the ink bbox, upscaled)      05 ink mask (luma threshold)
 *   02 overlay mask (skeleton/joint markers by hue)          06 silhouette (closed ink, holes filled)
 *   03 clean (overlay inpainted)                             07 regions (areas enclosed by ink)
 *   04 gray                                                  08 vector render  09 diff  10 centerlines
 * and data.json: box, joints, symmetry axis, regions (+mean colour), ink width, SVG paths, fidelity.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { Resvg } from '@resvg/resvg-js';
import {
  loadCrop, luma, hueSat, maskFrom, maskOp, invert, dilate, erode, close, open, fillHoles, label,
  componentMask, inpaint, meanColor, distanceTo, countMask, newMask,
  saveGray, saveMask, saveRgb, saveLabels,
} from './raster.js';
import {
  traceBoundaries, smoothLoop, smoothOpen, rdp, fitBezierClosed, fitBezierOpen, beziersToPath, thin, skeletonPaths,
} from './vectorize.js';

const args = process.argv.slice(2);
const cfgPath = args.find((a) => !a.startsWith('--'));
const only = (args.find((a) => a.startsWith('--only=')) ?? '').slice(7).split(',').filter(Boolean);
const cfg = JSON.parse(await fs.readFile(cfgPath, 'utf8'));
const OUT = path.join('output', 'trace', cfg.character);
const U = cfg.upscale ?? 2;

const inRanges = (h, ranges) => ranges.some(([a, b]) => h >= a && h <= b);
// Character ink is tinted (brown); sheet annotations (text, pointer lines, arrows) are neutral.
const isStrong = (L, sat) => L < cfg.ink.lumaMax && (sat >= (cfg.ink.inkSatMin ?? 0) || L < (cfg.ink.neutralDarkMax ?? -1));

async function tightenBox(box) {
  const { x, y, w, h } = box;
  const img = await loadCrop(cfg.source, { x, y, w, h });
  const g = luma(img);
  const { hue, sat } = hueSat(img);
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const k = j * w + i;
    const ink = isStrong(g[k], sat[k]) || (sat[k] >= cfg.overlay.satMin && inRanges(hue[k], cfg.overlay.hueRanges));
    if (!ink) continue;
    if (i < x0) x0 = i;
    if (j < y0) y0 = j;
    if (i > x1) x1 = i;
    if (j > y1) y1 = j;
  }
  const pad = 8;
  const nx = Math.max(0, x0 - pad);
  const ny = Math.max(0, y0 - pad);
  return { x: x + nx, y: y + ny, w: Math.min(w - nx, x1 - x0 + 1 + 2 * pad), h: Math.min(h - ny, y1 - y0 + 1 + 2 * pad) };
}

function keepLarge(m, frac = 0.05, minArea = 0) {
  const lab = label(m);
  if (!lab.comps.length) return m;
  const big = Math.max(...lab.comps.map((c) => c.area));
  return componentMask(lab, lab.comps.filter((c) => c.area >= Math.max(minArea, big * frac)).map((c) => c.id));
}

function removeSpecks(m, minArea) {
  const lab = label(m);
  return componentMask(lab, lab.comps.filter((c) => c.area >= minArea).map((c) => c.id));
}

/** Best vertical mirror axis of a mask (x in crop px) and its XOR mismatch ratio. */
function symmetryAxis(m) {
  const { w, h, d } = m;
  let best = { axis: w / 2, err: Infinity };
  const total = countMask(m) || 1;
  for (let a2 = Math.round(w * 0.7); a2 <= Math.round(w * 1.3); a2++) {
    // axis = a2/2 ; mirror x -> a2 - 1 - x
    let bad = 0;
    for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
      const mx = a2 - 1 - x;
      const v = d[y * w + x];
      const mv = mx >= 0 && mx < w ? d[y * w + mx] : 0;
      if (v !== mv) bad++;
    }
    const err = (bad * 4) / (2 * total);
    if (err < best.err) best = { axis: a2 / 2, err };
  }
  return best;
}

function loopToPath(loop, { sigma, maxErr, s }) {
  const sm = smoothLoop(loop, { sigma });
  const curves = fitBezierClosed(sm, maxErr);
  return { d: beziersToPath(curves, { closed: true, scale: s, dp: 2 }), segs: curves.length };
}

function median(arr) {
  if (!arr.length) return 0;
  const a = [...arr].sort((x, y) => x - y);
  return a[Math.floor(a.length / 2)];
}

async function renderSvg(svg, width) {
  const png = new Resvg(svg, { fitTo: { mode: 'width', value: width } }).render();
  return { w: png.width, h: png.height, rgba: png.pixels };
}


/**
 * Joint markers on an overlaid skeleton: thickest points along the overlay's own skeleton
 * (discs are wider than bone strokes) + free bone ends. Coordinates in crop-local original px.
 */
function detectJoints(overlayRaw, img, s) {
  const ov = close(overlayRaw, U);
  const dt = distanceTo(invert(ov));
  const sk = thin(ov);
  const { w } = ov;
  const sk_i = [];
  for (let i = 0; i < sk.d.length; i++) if (sk.d[i]) sk_i.push(i);
  if (!sk_i.length) return [];
  const medR = median(sk_i.map((i) => dt[i]));
  const cand = sk_i.filter((i) => dt[i] >= 1.3 * medR).sort((a, b) => dt[b] - dt[a]);
  const acc = [];
  const near = (x, y, r) => acc.some((j) => Math.hypot(j.px - x, j.py - y) < r);
  for (const i of cand) {
    const x = i % w;
    const y = (i / w) | 0;
    if (near(x, y, Math.max(2.2 * dt[i], 4 * medR))) continue;
    acc.push({ px: x, py: y, R: dt[i], end: false });
  }
  // free ends of bones (skeleton endpoints) that are not already a disc
  const on = (x, y) => x >= 0 && y >= 0 && x < w && y < sk.h && sk.d[y * w + x];
  for (const i of sk_i) {
    const x = i % w;
    const y = (i / w) | 0;
    let n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && on(x + dx, y + dy)) n++;
    if (n === 1 && !near(x, y, 5 * medR)) acc.push({ px: x, py: y, R: dt[i], end: true });
  }
  // Isolated round markers (pivot dots drawn on part breakdowns, no bones attached)
  for (const c of label(ov).comps) {
    const bw = c.bbox[2] - c.bbox[0] + 1;
    const bh = c.bbox[3] - c.bbox[1] + 1;
    const R = Math.max(bw, bh) / 2;
    const fill = c.area / (Math.PI * R * R);
    if (fill > 0.6 && Math.min(bw, bh) / Math.max(bw, bh) > 0.7 && R >= 2 * U && !near(c.cx, c.cy, R * 1.5)) {
      acc.push({ px: Math.round(c.cx), py: Math.round(c.cy), R, end: false, marker: true });
    }
  }
  return acc.map((j) => {
    const r = Math.max(2, Math.round(j.R * 0.6));
    let R = 0;
    let B = 0;
    let n = 0;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const X = j.px + dx;
      const Y = j.py + dy;
      if (X < 0 || Y < 0 || X >= w || Y >= ov.h || !overlayRaw.d[Y * w + X]) continue;
      const k = Y * w + X;
      R += img.rgb[3 * k];
      B += img.rgb[3 * k + 2];
      n++;
    }
    return {
      x: Number((j.px * s).toFixed(1)),
      y: Number((j.py * s).toFixed(1)),
      r: Number((j.R * s).toFixed(1)),
      kind: n && R / n > (B / n) * 0.8 ? 'magenta' : 'cyan',
      end: j.end,
      marker: Boolean(j.marker),
    };
  }).sort((a, b) => a.y - b.y || a.x - b.x);
}


/**
 * Auto layout: find the separate drawings inside a sheet region (tinted ink + overlay markers,
 * closed and hole-filled), merge fragments that sit close together, sort left->right.
 * Returns boxes in ORIGINAL image px. Throws if the count differs from names.length.
 */
async function detectLayout(row) {
  const [x, y, w, h] = row.region;
  const img = await loadCrop(cfg.source, { x, y, w, h });
  const g = luma(img);
  const { hue, sat } = hueSat(img);
  const m = maskFrom(w, h, (k) => isStrong(g[k], sat[k]) || (sat[k] >= cfg.overlay.satMin && inRanges(hue[k], cfg.overlay.hueRanges)));
  const blobs = fillHoles(close(m, 3));
  const lab = label(blobs);
  let boxes = lab.comps.filter((c) => c.area >= (row.minArea ?? 300)).map((c) => [...c.bbox]);
  const gap = row.mergeGap ?? 8;
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      const dx = Math.max(0, Math.max(a[0], b[0]) - Math.min(a[2], b[2]));
      const dy = Math.max(0, Math.max(a[1], b[1]) - Math.min(a[3], b[3]));
      if (dx <= gap && dy <= gap) {
        boxes[i] = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
        boxes.splice(j, 1);
        merged = true;
        break outer;
      }
    }
  }
  boxes.sort((a, b) => a[0] - b[0]);
  const pad = row.pad ?? 10;
  const out = boxes.map(([x0, y0, x1, y1]) => {
    const bx = Math.max(0, x0 - pad);
    const by = Math.max(0, y0 - pad);
    return { x: x + bx, y: y + by, w: Math.min(w - bx, x1 - x0 + 1 + 2 * pad), h: Math.min(h - by, y1 - y0 + 1 + 2 * pad) };
  });
  if (out.length !== row.names.length) {
    throw new Error(`layout ${row.kind}: found ${out.length} drawings, expected ${row.names.length}: ${JSON.stringify(out)}`);
  }
  return row.names.map((name, i) => ({ name, kind: row.kind, box: out[i] }));
}

async function processCrop(name, roughBox, kind) {
  const dir = path.join(OUT, name);
  await fs.mkdir(dir, { recursive: true });
  const box = await tightenBox(roughBox);
  const img = await loadCrop(cfg.source, box, { scale: U });
  const { w, h } = img;
  const s = 1 / U; // vector coords are emitted in crop-local ORIGINAL pixels

  // 02 overlay (skeleton markers) + joints
  const { hue, sat } = hueSat(img);
  const overlayRaw = maskFrom(w, h, (i) => sat[i] >= cfg.overlay.satMin && inRanges(hue[i], cfg.overlay.hueRanges));
  let overlay = dilate(overlayRaw, cfg.overlay.grow * U);
  // Round pivot markers carry a dark outline ring: widen the mask around round blobs so the
  // inpaint removes the ring too (otherwise it is traced as a small circle of ink).
  {
    const lab = label(overlayRaw);
    const round = lab.comps.filter((c) => {
      const bw = c.bbox[2] - c.bbox[0] + 1;
      const bh = c.bbox[3] - c.bbox[1] + 1;
      return c.area > 12 * U * U && c.area / (bw * bh) > 0.6 && Math.min(bw, bh) / Math.max(bw, bh) > 0.7;
    }).map((c) => c.id);
    if (round.length) overlay = maskOp(overlay, dilate(componentMask(lab, round), (cfg.overlay.grow + (cfg.overlay.markerRing ?? 2.5)) * U), 'or');
  }
  const joints = countMask(overlayRaw) > 50 ? detectJoints(overlayRaw, img, s) : [];

  // 03 clean, 04 gray, 05 ink (2 tiers: strong outline, weak inner/detail lines)
  const clean = countMask(overlay) ? inpaint(img, overlay) : img;
  const gray = luma(clean);
  const cs = hueSat(clean);
  let strong = removeSpecks(maskFrom(w, h, (i) => isStrong(gray[i], cs.sat[i])), 6 * U * U);
  const weakRaw = maskFrom(w, h, (i) => !strong.d[i] && gray[i] < (cfg.ink.lumaWeak ?? 0)
    && cs.sat[i] >= (cfg.ink.weakSatMin ?? 0.12) && inRanges(cs.hue[i], cfg.ink.weakHues ?? [[0, 360]]));
  let weak = removeSpecks(weakRaw, 10 * U * U);
  // Annotation pointers: neutral (unsaturated) dark strokes entering from the crop edge (the
  // stroke itself is trimmed later as a border spur). The pointer's end dot is often detached
  // from it (colour fringing where it crosses tinted ink) and its anti-aliased rim reads as
  // tinted ink -> a ring. Chain neutral blobs lying near the pointer end and drop ink around them.
  {
    const neutral = maskFrom(w, h, (i) => gray[i] < (cfg.ink.lumaWeak ?? 150) && cs.sat[i] < (cfg.ink.inkSatMin ?? 0.15));
    const lab = label(neutral);
    const touches = (c) => c.bbox[0] <= 1 || c.bbox[1] <= 1 || c.bbox[2] >= w - 2 || c.bbox[3] >= h - 2;
    const chainR = (cfg.ink.pointerChain ?? 6) * U;
    const reach = lab.comps.filter((c) => c.area >= 8 * U * U && touches(c));
    const dots = [];
    const boxGap = (p, q) => Math.hypot(Math.max(0, p.bbox[0] - q.bbox[2], q.bbox[0] - p.bbox[2]), Math.max(0, p.bbox[1] - q.bbox[3], q.bbox[1] - p.bbox[3]));
    for (let grew = true; grew;) {
      grew = false;
      for (const c of lab.comps) {
        if (touches(c) || dots.includes(c) || c.area < 4 * U * U) continue;
        if ([...reach, ...dots].some((r) => boxGap(r, c) <= chainR)) { dots.push(c); grew = true; }
      }
    }
    if (dots.length) {
      const halo = dilate(componentMask(lab, dots.map((c) => c.id)), Math.round((cfg.ink.pointerHalo ?? 2) * U));
      strong = maskOp(strong, halo, 'sub');
      weak = maskOp(weak, halo, 'sub');
    }
  }
  const ink = maskOp(strong, weak, 'or');

  const warnings = [];
  let edgeInk = 0;
  for (let x = 0; x < w; x++) edgeInk += ink.d[x] + ink.d[(h - 1) * w + x];
  for (let y = 0; y < h; y++) edgeInk += ink.d[y * w] + ink.d[y * w + w - 1];
  if (edgeInk > 2 * U) warnings.push(`ink touches the crop edge (${edgeInk}px) — enlarge the box`);

  // 06 silhouette: seal small gaps, fill enclosed areas, keep the main body (and big siblings)
  const inkClosed = close(ink, cfg.ink.closeRadius * U);
  let sil = keepLarge(fillHoles(inkClosed), 0.05, 400 * U * U);
  // Leaky outlines: a small gap in a light outline (e.g. wool meeting an ear) lets the background
  // flood an enclosed area. Seal with a bigger close; if that encloses much more, keep it but carve
  // back the concavities the big close bridged: grow the outside geodesically through ink-free
  // pixels for capR steps (dips between scallops come back, the sealed interior stays).
  // Radii are tried smallest-first; the first one that encloses much more area wins.
  const silArea0 = Math.max(1, countMask(sil));
  for (let rr = cfg.ink.closeRadius + 2; rr <= (cfg.ink.gapCloseMax ?? 12); rr += 2) {
    const capR = Math.round(rr * U);
    const big = keepLarge(fillHoles(close(ink, capR)), 0.05, 400 * U * U);
    const gain = countMask(big) / silArea0;
    if (gain > (cfg.ink.gapGainMin ?? 1.25)) {
      const free = invert(inkClosed);
      let outside = invert(big);
      for (let k = 0; k < capR + U; k++) outside = maskOp(outside, maskOp(dilate(outside, 1), free, 'and'), 'or');
      sil = keepLarge(fillHoles(maskOp(big, outside, 'sub')), 0.05, 400 * U * U);
      warnings.push(`outline gap sealed (close ${rr}px, area x${gain.toFixed(2)})`);
      break;
    }
  }
  // Open outlines: limb pieces drawn without the edge that joins the body, or outlines the artist
  // let fade out (wool edge under a chin). Candidate bridges join two free ends of substantial
  // ink paths, shortest first; a bridge is kept only if it actually encloses new area (gain
  // test), so internal strokes (lashes, mouth) never get joined. Bridges -> open_edges.
  const openEdges = [];
  {
    const skel = thin(inkClosed);
    const paths = skeletonPaths(skel, { minLen: 2 }).filter((p) => !p.closed);
    const total = paths.reduce((acc, p) => acc + p.pts.length, 0);
    // free end = a path end that no other path shares (degree-1 pixel); keep only ends of
    // substantial paths so short spurs (hoof clefts, texture flicks) are ignored
    const key = (q) => `${Math.floor(q[0])},${Math.floor(q[1])}`;
    const endCount = new Map();
    for (const p of paths) for (const q of [p.pts[0], p.pts[p.pts.length - 1]]) endCount.set(key(q), (endCount.get(key(q)) ?? 0) + 1);
    const near = (q, r) => paths.some((p) => p.pts.some((z) => z !== q && Math.hypot(z[0] - q[0], z[1] - q[1]) < r && !p.pts.includes(q)));
    const free = [];
    for (const p of paths) {
      if (p.pts.length < 0.08 * total) continue;
      for (const q of [p.pts[0], p.pts[p.pts.length - 1]]) {
        if (endCount.get(key(q)) === 1 && !near(q, 1.6)) free.push(q);
      }
    }
    const pairs = [];
    for (let i = 0; i < free.length; i++) for (let j = i + 1; j < free.length; j++) {
      pairs.push([Math.hypot(free[i][0] - free[j][0], free[i][1] - free[j][1]), i, j]);
    }
    pairs.sort((x, y) => x[0] - y[0]);
    const drawBridge = (m, A, B, L) => {
      const r = Math.max(1, Math.round(U));
      for (let k = 0; k <= L; k += 0.5) {
        const X = Math.round(A[0] + ((B[0] - A[0]) * k) / L);
        const Y = Math.round(A[1] + ((B[1] - A[1]) * k) / L);
        for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
          if (X + dx >= 0 && Y + dy >= 0 && X + dx < w && Y + dy < h) m.d[(Y + dy) * w + X + dx] = 1;
        }
      }
    };
    let bridged = inkClosed;
    let area = countMask(sil);
    const used = new Set();
    let tried = 0;
    for (const [L, i, j] of pairs) {
      if (used.has(i) || used.has(j) || L > 0.9 * Math.hypot(w, h) || L < 3 * U) continue;
      if (tried++ >= (cfg.ink.maxBridgeTries ?? 40)) break;
      const trial = { ...bridged, d: bridged.d.slice() };
      drawBridge(trial, free[i], free[j], L);
      const trialSil = keepLarge(fillHoles(trial), 0.05, 400 * U * U);
      const gain = countMask(trialSil) - area;
      // a real closure encloses far more than the bridge itself
      if (gain < Math.max(0.05 * area, 40 * L * U, 300 * U * U)) continue;
      used.add(i);
      used.add(j);
      bridged = trial;
      sil = trialSil;
      area += gain;
      openEdges.push({ from: free[i].map((v) => Number((v * s).toFixed(1))), to: free[j].map((v) => Number((v * s).toFixed(1))), length_px: Number((L * s).toFixed(1)) });
    }
  }
  // Drop thin spurs that stick out of the body (annotation pointers, stray hairs): open the
  // filled silhouette, keep ink only near the opened core.
  // Only thin pieces that stick out past the body's core are removed (pointers come from outside
  // the drawing); thin features within it (outlines, tufts) must stay.
  const spurR = Math.round((cfg.ink.spurRadius ?? 3) * U);
  if (spurR > 0) {
    const core = open(sil, spurR);
    if (countMask(core) > 0.5 * countMask(sil)) {
      const thinBits = label(maskOp(sil, dilate(core, spurR), 'sub'));
      // bbox of the opened core; a thin piece sticking out past it by > spurR is a pointer/stub
      let cx0 = w, cy0 = h, cx1 = -1, cy1 = -1;
      for (let i = 0; i < core.d.length; i++) if (core.d[i]) {
        const x = i % w; const y = (i / w) | 0;
        if (x < cx0) cx0 = x; if (y < cy0) cy0 = y; if (x > cx1) cx1 = x; if (y > cy1) cy1 = y;
      }
      const drop = thinBits.comps
        .filter((c) => c.bbox[0] < cx0 - 2 * spurR || c.bbox[1] < cy0 - 2 * spurR || c.bbox[2] > cx1 + 2 * spurR || c.bbox[3] > cy1 + 2 * spurR)
        .map((c) => c.id);
      if (drop.length) {
        sil = keepLarge(maskOp(sil, componentMask(thinBits, drop), 'sub'), 0.05, 400 * U * U);
        warnings.push(`removed ${drop.length} border spur(s)`);
      }
    }
  }
  const silD1 = dilate(sil, 1);
  const inkIn = maskOp(ink, silD1, 'and');
  const strongIn = maskOp(strong, silD1, 'and');
  const weakIn = maskOp(weak, silD1, 'and');

  // ink width (median diameter on the skeleton of the strong lines)
  const skS = thin(strongIn);
  const dtS = distanceTo(invert(strongIn));
  const widths = [];
  for (let i = 0; i < skS.d.length; i++) if (skS.d[i]) widths.push(2 * dtS[i]);
  const inkWidth = median(widths);

  // Blobs: strong-ink areas much thicker than a line (pupils, mouth, hooves) -> filled shapes
  const blobR = Math.max(2, (cfg.ink.blobK ?? 1.9) * inkWidth / 2);
  const blobCore = maskFrom(w, h, (i) => dtS[i] > blobR);
  const blobMask = maskOp(dilate(blobCore, Math.round(blobR + 1)), strongIn, 'and');
  const blobLab = label(blobMask);
  const blobs = [];
  for (const c of blobLab.comps.filter((q) => q.area >= 12 * U * U)) {
    const m = componentMask(blobLab, c.id);
    const loops = traceBoundaries(m).filter((l) => l.area < 0).sort((x, y) => x.area - y.area);
    if (!loops.length) continue;
    blobs.push({
      centroid: [Number((c.cx * s).toFixed(1)), Number((c.cy * s).toFixed(1))],
      bbox: c.bbox.map((v) => Number((v * s).toFixed(1))),
      area_px: Math.round(c.area * s * s),
      color: meanColor(clean, m),
      d: loopToPath(loops[0].pts, { sigma: 0.9 * U / 2, maxErr: 0.4 * U, s }).d,
    });
  }

  // 07 regions: areas enclosed by ink (both tiers) inside the silhouette
  const interior = maskOp(sil, dilate(inkIn, 1), 'sub');
  const regLab = label(interior);
  const minRegion = 25 * U * U;
  const regions = regLab.comps
    .filter((c) => c.area >= minRegion)
    .map((c) => ({ ...c, color: meanColor(clean, componentMask(regLab, c.id)) }))
    .sort((a, b) => b.area - a.area);

  // 08 vectors
  const silLoops = traceBoundaries(sil).filter((l) => l.area < 0).sort((a, b) => a.area - b.area);
  const silPaths = silLoops.map((l) => loopToPath(l.pts, { sigma: 1.6 * U / 2, maxErr: 0.6 * U, s }).d);
  const grow = Math.max(1, Math.round((inkWidth / 2)));
  const regionPaths = [];
  for (const r of regions) {
    const m = dilate(componentMask(regLab, r.id), grow);
    const loops = traceBoundaries(m).filter((l) => l.area < 0).sort((a, b) => a.area - b.area);
    if (!loops.length) continue;
    const p = loopToPath(loops[0].pts, { sigma: 1.4 * U / 2, maxErr: 0.6 * U, s });
    regionPaths.push({
      id: r.id,
      area_px: Math.round(r.area * s * s),
      centroid: [Number((r.cx * s).toFixed(1)), Number((r.cy * s).toFixed(1))],
      bbox: r.bbox.map((v) => Number((v * s).toFixed(1))),
      color: r.color,
      d: p.d,
      segments: p.segs,
    });
  }
  let inkSegs = 0;
  const inkPath = (m) => traceBoundaries(m)
    .filter((l) => Math.abs(l.area) >= 3 * U * U)
    .map((l) => {
      const p = loopToPath(l.pts, { sigma: 0.9 * U / 2, maxErr: 0.35 * U, s });
      inkSegs += p.segs;
      return p.d;
    })
    .join(' ');
  const inkD = inkPath(strongIn);
  const weakD = inkPath(weakIn);
  const strongColor = meanColor(clean, strongIn);
  const weakColor = meanColor(clean, weakIn);

  // 10 centerlines (open strokes with measured width): strong lines minus blobs, and weak lines
  const centerOf = (m, tier) => {
    const sk = thin(m);
    const dtm = distanceTo(invert(m));
    return skeletonPaths(sk, { minLen: 3 * U }).map(({ pts, closed }) => {
      const ws = pts.map(([x, y]) => 2 * dtm[Math.floor(y) * w + Math.floor(x)]);
      const simp = rdp(smoothOpen(pts, { sigma: U }), 0.3 * U);
      const curves = fitBezierOpen(simp, 0.6 * U);
      return {
        tier,
        closed,
        d: beziersToPath(curves, { scale: s, dp: 2, closed }),
        width: Number((median(ws) * s).toFixed(2)),
        length_px: Number((pts.length * s).toFixed(1)),
      };
    });
  };
  const center = [...centerOf(maskOp(strongIn, blobMask, 'sub'), 'strong'), ...centerOf(weakIn, 'weak')];
  const dt = dtS;

  const W1 = Number((w * s).toFixed(2));
  const H1 = Number((h * s).toFixed(2));
  const regionSvg = regionPaths.map((r) => `<path d="${r.d}" fill="${r.color}"/>`).join('\n  ');
  const vectorSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W1}" height="${H1}" viewBox="0 0 ${W1} ${H1}">
  <rect width="100%" height="100%" fill="${cfg.paper}"/>
  ${regionSvg}
  <path d="${weakD}" fill="${weakColor}" fill-rule="evenodd"/>
  <path d="${inkD}" fill="${strongColor}" fill-rule="evenodd"/>
</svg>\n`;
  const inkOnlySvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W1}" height="${H1}" viewBox="0 0 ${W1} ${H1}"><rect width="100%" height="100%" fill="#fff"/><path d="${weakD} ${inkD}" fill="#000" fill-rule="nonzero"/></svg>`;
  const centerSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W1}" height="${H1}" viewBox="0 0 ${W1} ${H1}">
  <rect width="100%" height="100%" fill="#fff"/>
  ${silPaths.map((d) => `<path d="${d}" fill="#F1F5F9" stroke="#94A3B8" stroke-width="0.8"/>`).join('\n  ')}
  ${blobs.map((b) => `<path d="${b.d}" fill="#111"/>`).join('\n  ')}
  ${center.map((c) => `<path d="${c.d}" fill="none" stroke="${c.tier === 'weak' ? '#B45309' : '#111'}" stroke-width="${Math.max(0.6, c.width)}" stroke-linecap="round" stroke-linejoin="round"/>`).join('\n  ')}
  ${joints.map((j) => `<circle cx="${j.x}" cy="${j.y}" r="${Math.max(2.5, j.r * 0.6)}" fill="${j.kind === 'cyan' ? '#22D3EE' : '#E879F9'}" stroke="#0F172A" stroke-width="0.8"/>`).join('\n  ')}
</svg>\n`;
  await fs.writeFile(path.join(dir, 'vector.svg'), vectorSvg);
  await fs.writeFile(path.join(dir, 'centerlines.svg'), centerSvg);

  // Fidelity: ink IoU (vector ink vs bitmap ink) + mean luma error of the full render
  const vi = await renderSvg(inkOnlySvg, w);
  let inter = 0;
  let uni = 0;
  const vecInk = newMask(w, h);
  for (let i = 0; i < w * h; i++) {
    const a = vi.rgba[4 * i] < 128 ? 1 : 0;
    vecInk.d[i] = a;
    const b = inkIn.d[i];
    if (a && b) inter++;
    if (a || b) uni++;
  }
  const vr = await renderSvg(vectorSvg, w);
  let lumErr = 0;
  let lumN = 0;
  for (let i = 0; i < w * h; i++) {
    if (!sil.d[i]) continue;
    const L = 0.299 * vr.rgba[4 * i] + 0.587 * vr.rgba[4 * i + 1] + 0.114 * vr.rgba[4 * i + 2];
    lumErr += Math.abs(L - gray[i]);
    lumN++;
  }
  // Boundary distance: mean distance from vector-ink pixels to bitmap ink (px, original scale)
  const dToInk = distanceTo(inkIn);
  let bd = 0;
  let bn = 0;
  for (let i = 0; i < w * h; i++) if (vecInk.d[i]) { bd += dToInk[i]; bn++; }

  // Debug images
  await saveRgb(img, path.join(dir, '01_crop.png'));
  await saveMask(overlay, path.join(dir, '02_overlay.png'));
  await saveRgb(clean, path.join(dir, '03_clean.png'));
  await saveGray(gray, w, h, path.join(dir, '04_gray.png'));
  await saveMask(inkIn, path.join(dir, '05_ink.png'));
  await saveMask(sil, path.join(dir, '06_silhouette.png'));
  await saveLabels({ ...regLab, d: regLab.d.map((v) => (regions.some((r) => r.id === v) ? v : -1)) }, path.join(dir, '07_regions.png'), { lineMask: inkIn });
  await sharp(Buffer.from(vr.rgba), { raw: { width: vr.w, height: vr.h, channels: 4 } }).png().toFile(path.join(dir, '08_vector.png'));
  const diff = new Uint8Array(w * h * 3).fill(255);
  for (let i = 0; i < w * h; i++) {
    const a = inkIn.d[i];
    const b = vecInk.d[i];
    const c = a && b ? [40, 40, 40] : a ? [230, 30, 60] : b ? [30, 90, 230] : [255, 255, 255];
    diff.set(c, 3 * i);
  }
  await saveRgb({ w, h, rgb: diff }, path.join(dir, '09_diff.png'));
  const cr = await renderSvg(centerSvg, w);
  await sharp(Buffer.from(cr.rgba), { raw: { width: cr.w, height: cr.h, channels: 4 } }).png().toFile(path.join(dir, '10_centerlines.png'));

  const sym = kind === 'view' || name.endsWith('_front') || name.endsWith('_back') || /^(arm|leg)_(left|right)$/.test(name) ? symmetryAxis(sil) : null;
  // Overview measurements (silhouette bbox, ground line) in crop-local original px
  let sx0 = w;
  let sy0 = h;
  let sx1 = 0;
  let sy1 = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (sil.d[y * w + x]) {
    if (x < sx0) sx0 = x;
    if (y < sy0) sy0 = y;
    if (x > sx1) sx1 = x;
    if (y > sy1) sy1 = y;
  }
  const data = {
    name,
    kind,
    box_original_px: box,
    upscale: U,
    silhouette: {
      bbox: [sx0, sy0, sx1 + 1, sy1 + 1].map((v) => Number((v * s).toFixed(1))),
      height: Number(((sy1 - sy0 + 1) * s).toFixed(1)),
      width: Number(((sx1 - sx0 + 1) * s).toFixed(1)),
      paths: silPaths,
    },
    symmetry: sym ? { axis_x: Number((sym.axis * s).toFixed(2)), mismatch: Number(sym.err.toFixed(4)) } : null,
    joints,
    ink: {
      width_px: Number((inkWidth * s).toFixed(2)),
      bezier_segments: inkSegs,
      strong: { color: strongColor, d: inkD },
      weak: { color: weakColor, d: weakD },
    },
    blobs,
    regions: regionPaths,
    centerlines: center,
    warnings,
    open_edges: openEdges,
    fidelity: {
      ink_iou: Number((inter / Math.max(1, uni)).toFixed(4)),
      ink_mean_offset_px: Number(((bd / Math.max(1, bn)) * s).toFixed(3)),
      render_mean_luma_err: Number((lumErr / Math.max(1, lumN)).toFixed(2)),
    },
  };
  await fs.writeFile(path.join(dir, 'data.json'), JSON.stringify(data, null, 2));
  return data;
}

async function contactSheet(names) {
  const cols = ['01_crop', '04_gray', '05_ink', '07_regions', '08_vector', '09_diff', '10_centerlines'];
  const cellW = 230;
  const rows = [];
  for (const n of names) {
    const dir = path.join(OUT, n);
    const tiles = await Promise.all(cols.map(async (c) => sharp(path.join(dir, `${c}.png`)).resize(cellW, cellW, { fit: 'contain', background: '#ffffff' }).png().toBuffer()));
    rows.push(tiles);
  }
  const labelH = 26;
  const head = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${cols.length * cellW}" height="${labelH}">${cols.map((c, i) => `<text x="${i * cellW + cellW / 2}" y="18" text-anchor="middle" font-family="DejaVu Sans" font-size="14" font-weight="700">${c}</text>`).join('')}</svg>`);
  const comps = [{ input: head, left: 0, top: 0 }];
  rows.forEach((tiles, r) => tiles.forEach((t, c) => comps.push({ input: t, left: c * cellW, top: labelH + r * cellW })));
  const out = path.join(OUT, `contact_${names[0]}${names.length > 1 ? `_${names.length}` : ''}.png`);
  await sharp({ create: { width: cols.length * cellW, height: labelH + rows.length * cellW, channels: 3, background: '#fff' } }).composite(comps).png().toFile(out);
  return out;
}

const summary = {};
const jobs = [];
for (const row of cfg.layout ?? []) jobs.push(...(await detectLayout(row)));
for (const [kind, entries] of [['view', cfg.views ?? {}], ['part', cfg.parts ?? {}]]) {
  for (const [name, spec] of Object.entries(entries)) {
    const [x, y, w, h] = spec.box;
    const i = jobs.findIndex((j) => j.name === name);
    const job = { name, kind, box: { x, y, w, h }, manual: true };
    if (i >= 0) jobs[i] = job; else jobs.push(job);
  }
}
await fs.mkdir(OUT, { recursive: true });
await fs.writeFile(path.join(OUT, 'layout.json'), JSON.stringify(jobs, null, 2));
for (const job of jobs) {
  if (only.length && !only.includes(job.name)) continue;
  const t0 = Date.now();
  const d = await processCrop(job.name, job.box, job.kind);
  summary[job.name] = { kind: job.kind, warnings: d.warnings, ...d.fidelity, ink_width: d.ink.width_px, regions: d.regions.length, joints: d.joints.length, symmetry: d.symmetry, ms: Date.now() - t0 };
  console.log(job.name, JSON.stringify(summary[job.name]));
}
await fs.writeFile(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
const views = Object.keys(summary).filter((n) => summary[n].kind === 'view');
const parts = Object.keys(summary).filter((n) => summary[n].kind === 'part');
if (views.length) console.log('contact:', await contactSheet(views));
if (parts.length) console.log('contact:', await contactSheet(parts));
