import { transformPoint } from './ik.js';

/**
 * Soft (bendy) body renderer.
 *
 * rig.soft_bodies[partId] = {
 *   base_bone: 'torso',
 *   bands: [ { bone: 'chest', y_from: 430, y_to: 370 }, { bone: 'head', y_from: 300, y_to: 240 } ],
 *   layers: [ { points: [[x, y], ...], closed, fill, stroke, stroke_width, opacity, linecap, smooth } ],
 * }
 *
 * Every rest-space point is skinned by its rest y: a band's weight ramps 0 -> 1 from y_from to
 * y_to (nested bands, top band wins). World position = blend of the bones' world matrices, so
 * the outline, shading and highlights bend together like one jelly.
 */

function smoothstep(a, b, x) {
  const u = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return u * u * (3 - 2 * u);
}

export function softBodyWeights(body, y) {
  const bands = body.bands || [];
  const s = bands.map((b) => smoothstep(b.y_from, b.y_to, y));
  const weights = [{ bone: body.base_bone, w: 1 - (s[0] ?? 0) }];
  for (let k = 0; k < bands.length; k++) {
    const w = Math.max(0, s[k] - (s[k + 1] ?? 0));
    weights.push({ bone: bands[k].bone, w });
  }
  return weights;
}

function skinPoint(body, worldMatrices, p) {
  const ws = softBodyWeights(body, p[1]);
  const m = [0, 0, 0, 0, 0, 0];
  let total = 0;
  for (const { bone, w } of ws) {
    if (w <= 1e-6) continue;
    const M = worldMatrices[bone];
    if (!M) continue;
    for (let i = 0; i < 6; i++) m[i] += M[i] * w;
    total += w;
  }
  if (total < 1e-6) return p;
  for (let i = 0; i < 6; i++) m[i] /= total;
  return transformPoint(m, p);
}

/** Catmull-Rom spline through points -> SVG cubic Bézier path. */
export function catmullRomPath(pts, closed) {
  const n = pts.length;
  if (n < 2) return '';
  const f = (v) => v.toFixed(1);
  const get = (i) => {
    if (closed) return pts[(i + n) % n];
    return pts[Math.max(0, Math.min(n - 1, i))];
  };
  let d = `M ${f(pts[0][0])} ${f(pts[0][1])}`;
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const p0 = get(i - 1);
    const p1 = get(i);
    const p2 = get(i + 1);
    const p3 = get(i + 2);
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C ${f(c1[0])} ${f(c1[1])} ${f(c2[0])} ${f(c2[1])} ${f(p2[0])} ${f(p2[1])}`;
  }
  return closed ? `${d} Z` : d;
}

export function renderSoftBodySvg(rig, evalState, partId, idPrefix = '') {
  const body = rig.soft_bodies?.[partId];
  if (!body) return null;
  const out = [];
  for (const layer of body.layers) {
    const pts = layer.points.map((p) => skinPoint(body, evalState.worldMatrices, p));
    const d = layer.smooth === false
      ? `M ${pts.map((p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' L ')}${layer.closed ? ' Z' : ''}`
      : catmullRomPath(pts, !!layer.closed);
    const attrs = [
      `d="${d}"`,
      `fill="${layer.fill ?? 'none'}"`,
      layer.stroke ? `stroke="${layer.stroke}" stroke-width="${layer.stroke_width ?? 6}" stroke-linejoin="round" stroke-linecap="${layer.linecap ?? 'round'}"` : '',
      layer.opacity !== undefined ? `opacity="${layer.opacity}"` : '',
    ].filter(Boolean).join(' ');
    out.push(`    <path ${attrs} />`);
  }
  return `  <g id="${idPrefix}${partId}">\n${out.join('\n')}\n  </g>`;
}
