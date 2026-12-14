/**
 * Easing functions and timeline keyframe interpolation utilities.
 */

const NAMED_CUBIC = {
  linear: [0, 0, 1, 1],
  easeIn: [0.42, 0, 1, 1],
  easeOut: [0, 0, 0.58, 1],
  easeInOut: [0.42, 0, 0.58, 1],
  easeInCubic: [0.32, 0, 0.67, 0],
  easeOutCubic: [0.33, 1, 0.68, 1],
  easeInOutCubic: [0.65, 0, 0.35, 1],
  easeOutBack: [0.34, 1.56, 0.64, 1],
  easeInOutBack: [0.68, -0.6, 0.32, 1.6],
};

function sampleBezier(p1, p2, t) {
  const inv = 1 - t;
  return 3 * inv * inv * t * p1 + 3 * inv * t * t * p2 + t * t * t;
}

function sampleBezierDerivative(p1, p2, t) {
  const inv = 1 - t;
  return 3 * inv * inv * p1 + 6 * inv * t * (p2 - p1) + 3 * t * t * (1 - p2);
}

/**
 * Solve cubic-bezier(x1, y1, x2, y2) for progress u in [0, 1].
 */
export function cubicBezier(x1, y1, x2, y2, u) {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  let t = u;
  for (let i = 0; i < 6; i++) {
    const err = sampleBezier(x1, x2, t) - u;
    if (Math.abs(err) < 1e-5) break;
    const d = sampleBezierDerivative(x1, x2, t);
    if (Math.abs(d) < 1e-6) break;
    t -= err / d;
  }
  t = Math.max(0, Math.min(1, t));
  return sampleBezier(y1, y2, t);
}

export function evalEasing(easeNameOrArray, u) {
  const clamped = Math.max(0, Math.min(1, u));
  if (!easeNameOrArray || easeNameOrArray === 'linear') return clamped;
  if (Array.isArray(easeNameOrArray) && easeNameOrArray.length === 4) {
    return cubicBezier(easeNameOrArray[0], easeNameOrArray[1], easeNameOrArray[2], easeNameOrArray[3], clamped);
  }
  if (easeNameOrArray === 'spring') {
    const c4 = (2 * Math.PI) / 3;
    return clamped === 0 ? 0 : clamped === 1 ? 1 : Math.pow(2, -8 * clamped) * Math.sin((clamped * 10 - 0.75) * c4) + 1;
  }
  const pts = NAMED_CUBIC[easeNameOrArray];
  if (pts) return cubicBezier(pts[0], pts[1], pts[2], pts[3], clamped);
  return clamped;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

function interpolateValue(a, b, alpha) {
  if (typeof a === 'number' && typeof b === 'number') {
    return lerp(a, b, alpha);
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.map((v, idx) => lerp(v, b[idx] ?? v, alpha));
  }
  return alpha < 0.5 ? a : b;
}

/**
 * Sample a sorted array of keyframe objects at time t.
 * Uses the `ease` property on the destination keyframe (or source fallback).
 */
export function sampleTrack(keyframes, t, defaults = {}) {
  if (!keyframes || keyframes.length === 0) return { ...defaults };
  const sorted = [...keyframes].sort((a, b) => a.t - b.t);
  if (t <= sorted[0].t) return { ...defaults, ...sorted[0] };
  if (t >= sorted[sorted.length - 1].t) return { ...defaults, ...sorted[sorted.length - 1] };

  let prev = sorted[0];
  let next = sorted[sorted.length - 1];
  for (let i = 0; i < sorted.length - 1; i++) {
    if (t >= sorted[i].t && t <= sorted[i + 1].t) {
      prev = sorted[i];
      next = sorted[i + 1];
      break;
    }
  }

  const span = next.t - prev.t;
  const rawU = span > 1e-6 ? (t - prev.t) / span : 1;
  const alpha = evalEasing(next.ease ?? prev.ease ?? 'easeInOut', rawU);

  const out = { ...defaults };
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  for (const key of keys) {
    if (key === 't' || key === 'ease') continue;
    const va = prev[key] !== undefined ? prev[key] : defaults[key];
    const vb = next[key] !== undefined ? next[key] : (prev[key] !== undefined ? prev[key] : defaults[key]);
    if (va !== undefined && vb !== undefined) {
      out[key] = interpolateValue(va, vb, alpha);
    } else if (va !== undefined) {
      out[key] = va;
    } else if (vb !== undefined) {
      out[key] = vb;
    }
  }
  return out;
}
