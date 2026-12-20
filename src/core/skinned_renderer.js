import { transformPoint } from './ik.js';

/**
 * Skinned vector parts: traced SVG paths whose every anchor/control point is deformed by a
 * weighted blend of bone world matrices (linear blend skinning in 2D).
 *
 * rig.skinned_parts[partId] = {
 *   base: 'arm_left_upper',
 *   ramps: [ // applied in order; each moves weight from what is there so far onto `bone`
 *     { bone: 'arm_left_forearm', at: [x, y], dir: [dx, dy], half: 9, perp_half?: 30, perp_fall?: 10,
 *       layers?: [0, 7, 8] },   // optional: only these layer indices follow this ramp
 *   ],
 *   clip?: { d },             // optional clip path (skinned with the same weights)
 *   layers: [ { d, fill, stroke, stroke_width, fill_rule, opacity } ],
 * }
 *
 * Ramp weight t = smoothstep(-half, half, dot(p - at, dir)) (dir normalised), optionally
 * windowed across the ramp by |perp| < perp_half (+ perp_fall soft edge).
 */

const smooth = (a, b, x) => {
  const u = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return u * u * (3 - 2 * u);
};

export function skinWeights(part, p, layerIdx = null) {
  let ws = { [part.base]: 1 };
  for (const r of part.ramps ?? []) {
    if (r.layers && layerIdx != null && !r.layers.includes(layerIdx)) continue;
    const L = Math.hypot(r.dir[0], r.dir[1]) || 1;
    const dx = r.dir[0] / L;
    const dy = r.dir[1] / L;
    const vx = p[0] - r.at[0];
    const vy = p[1] - r.at[1];
    let t = smooth(-r.half, r.half, vx * dx + vy * dy);
    if (r.perp_half != null) {
      const perp = Math.abs(-vx * dy + vy * dx);
      t *= 1 - smooth(r.perp_half, r.perp_half + (r.perp_fall ?? 8), perp);
    }
    if (t <= 0) continue;
    const next = {};
    for (const [b, w] of Object.entries(ws)) next[b] = w * (1 - t);
    next[r.bone] = (next[r.bone] ?? 0) + t;
    ws = next;
  }
  return ws;
}

function blend(ws, mats) {
  const m = [0, 0, 0, 0, 0, 0];
  let tot = 0;
  for (const [b, w] of Object.entries(ws)) {
    if (w <= 1e-6 || !mats[b]) continue;
    for (let i = 0; i < 6; i++) m[i] += mats[b][i] * w;
    tot += w;
  }
  if (tot < 1e-6) return null;
  for (let i = 0; i < 6; i++) m[i] /= tot;
  return m;
}

/** Parse absolute M/L/C/Q/Z path data into [{cmd, pts}] (enough for traced paths). */
export function parsePath(d) {
  const toks = d.match(/[MLCQZmlcqz]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? [];
  const out = [];
  let i = 0;
  let cmd = null;
  const arity = { M: 1, L: 1, C: 3, Q: 2, Z: 0 };
  while (i < toks.length) {
    if (/[A-Za-z]/.test(toks[i])) {
      cmd = toks[i++].toUpperCase();
      if (cmd === 'Z') { out.push({ cmd, pts: [] }); continue; }
    }
    const n = arity[cmd];
    if (!n) { i++; continue; } // stray number (no command / after Z): skip, never stall
    const pts = [];
    for (let k = 0; k < n; k++) pts.push([Number(toks[i++]), Number(toks[i++])]);
    out.push({ cmd, pts });
    if (cmd === 'M') cmd = 'L';
  }
  return out;
}

export function serializePath(cmds, dp = 1) {
  return cmds.map((c) => (c.cmd === 'Z' ? 'Z' : `${c.cmd} ${c.pts.map((p) => `${p[0].toFixed(dp)} ${p[1].toFixed(dp)}`).join(' ')}`)).join(' ');
}

const parsed = new WeakMap();
function cached(layer) {
  if (!parsed.has(layer)) parsed.set(layer, parsePath(layer.d));
  return parsed.get(layer);
}

function skinPath(part, layer, mats, layerIdx = null) {
  const cmds = cached(layer);
  return serializePath(cmds.map((c) => ({
    cmd: c.cmd,
    pts: c.pts.map((p) => {
      const m = blend(skinWeights(part, p, layerIdx), mats);
      return m ? transformPoint(m, p) : p;
    }),
  })));
}

export function renderSkinnedPartSvg(rig, evalState, partId, idPrefix = '') {
  const part = rig.skinned_parts?.[partId];
  if (!part) return null;
  const mats = evalState.worldMatrices;
  const id = `${idPrefix}${partId}`;
  const layers = part.layers.map((l, li) => {
    const attrs = [
      `fill="${l.fill ?? 'none'}"`,
      l.fill_rule ? `fill-rule="${l.fill_rule}"` : '',
      l.stroke ? `stroke="${l.stroke}" stroke-width="${l.stroke_width ?? 1}" stroke-linejoin="round" stroke-linecap="round"` : '',
      l.opacity != null ? `opacity="${l.opacity}"` : '',
    ].filter(Boolean).join(' ');
    return `<path d="${skinPath(part, l, mats, li)}" ${attrs}/>`;
  });
  if (part.clip) {
    return `    <g id="${id}"><defs><clipPath id="${id}_clip"><path d="${skinPath(part, part.clip, mats)}"/></clipPath></defs><g clip-path="url(#${id}_clip)">\n      ${layers.join('\n      ')}\n    </g></g>`;
  }
  return `    <g id="${id}">\n      ${layers.join('\n      ')}\n    </g>`;
}
