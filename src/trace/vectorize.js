/**
 * Bitmap -> vector: boundary tracing, smoothing, RDP simplification, Schneider cubic Bézier
 * fitting, and centerline (skeleton) extraction for open strokes.
 */

// ---------------------------------------------------------------------------
// Closed boundaries (crack following on pixel edges -> loops of pixel-corner vertices)
// ---------------------------------------------------------------------------

/**
 * Trace all boundary loops of a binary mask. Each loop is an array of [x, y] corner points,
 * oriented so the mask is on the left (outer loops CCW in y-down screen space, holes CW).
 */
export function traceBoundaries(m) {
  const { w, h, d } = m;
  const at = (x, y) => (x >= 0 && y >= 0 && x < w && y < h ? d[y * w + x] : 0);
  // Directed edges keyed by start vertex; vertex id = y*(w+1)+x
  const W1 = w + 1;
  const out = new Map();
  const add = (x0, y0, x1, y1) => {
    const k = y0 * W1 + x0;
    if (!out.has(k)) out.set(k, []);
    out.get(k).push([x1, y1]);
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!at(x, y)) continue;
    // Mask pixel at (x,y): emit edges where the neighbour is empty, mask kept on the left
    if (!at(x, y - 1)) add(x + 1, y, x, y);         // top edge, walking left
    if (!at(x - 1, y)) add(x, y, x, y + 1);         // left edge, walking down
    if (!at(x, y + 1)) add(x, y + 1, x + 1, y + 1); // bottom edge, walking right
    if (!at(x + 1, y)) add(x + 1, y + 1, x + 1, y); // right edge, walking up
  }
  const loops = [];
  const take = (k, prevDir) => {
    const list = out.get(k);
    if (!list || !list.length) return null;
    if (list.length === 1 || !prevDir) return list.pop();
    // Saddle vertex: prefer the left turn (keeps diagonal pixels separate)
    const x = k % W1;
    const y = (k / W1) | 0;
    let best = 0;
    let bestScore = -Infinity;
    list.forEach(([nx, ny], idx) => {
      const dx = nx - x;
      const dy = ny - y;
      const cross = prevDir[0] * dy - prevDir[1] * dx;
      const score = -cross; // y-down: negative cross = left turn
      if (score > bestScore) { bestScore = score; best = idx; }
    });
    return list.splice(best, 1)[0];
  };
  for (const [k0, list] of out) {
    while (list.length) {
      const loop = [];
      let k = k0;
      let prev = null;
      let guard = 0;
      while (guard++ < 1e7) {
        const x = k % W1;
        const y = (k / W1) | 0;
        const nxt = take(k, prev);
        if (!nxt) break;
        loop.push([x, y]);
        prev = [nxt[0] - x, nxt[1] - y];
        k = nxt[1] * W1 + nxt[0];
        if (k === k0 && !(out.get(k0) ?? []).length) break;
        if (k === k0) break;
      }
      if (loop.length >= 4) loops.push(loop);
    }
  }
  return loops.map((pts) => ({ pts, area: signedArea(pts) }));
}

export function signedArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % pts.length];
    a += x0 * y1 - x1 * y0;
  }
  return a / 2;
}

/** Remove the staircase: drop collinear corners, then Gaussian-smooth the closed loop. */
export function smoothLoop(pts, { sigma = 1.2, iterations = 1 } = {}) {
  // Midpoints of pixel edges are a much better estimate of the true contour than corners
  let p = pts.map((a, i) => {
    const b = pts[(i + 1) % pts.length];
    return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  });
  const r = Math.max(1, Math.ceil(sigma * 2.5));
  const wts = [];
  for (let k = -r; k <= r; k++) wts.push(Math.exp(-(k * k) / (2 * sigma * sigma)));
  const ws = wts.reduce((s, v) => s + v, 0);
  for (let it = 0; it < iterations; it++) {
    const n = p.length;
    p = p.map((_, i) => {
      let x = 0;
      let y = 0;
      for (let k = -r; k <= r; k++) {
        const q = p[(i + k + n) % n];
        x += q[0] * wts[k + r];
        y += q[1] * wts[k + r];
      }
      return [x / ws, y / ws];
    });
  }
  return p;
}

export function smoothOpen(pts, { sigma = 1.2 } = {}) {
  const r = Math.max(1, Math.ceil(sigma * 2.5));
  const n = pts.length;
  return pts.map((_, i) => {
    if (i === 0 || i === n - 1) return pts[i];
    let x = 0;
    let y = 0;
    let s = 0;
    for (let k = -r; k <= r; k++) {
      const j = Math.max(0, Math.min(n - 1, i + k));
      const wt = Math.exp(-(k * k) / (2 * sigma * sigma));
      x += pts[j][0] * wt;
      y += pts[j][1] * wt;
      s += wt;
    }
    return [x / s, y / s];
  });
}

/** Ramer–Douglas–Peucker. */
export function rdp(pts, eps) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [x0, y0] = pts[a];
    const [x1, y1] = pts[b];
    const dx = x1 - x0;
    const dy = y1 - y0;
    const L = Math.hypot(dx, dy);
    let best = -1;
    let bestD = eps;
    for (let i = a + 1; i < b; i++) {
      // closed/near-closed runs (ends coincide): use distance to the end point instead
      const dd = L < 1e-6
        ? Math.hypot(pts[i][0] - x0, pts[i][1] - y0)
        : Math.abs((pts[i][0] - x0) * dy - (pts[i][1] - y0) * dx) / L;
      if (dd > bestD) { bestD = dd; best = i; }
    }
    if (best >= 0) {
      keep[best] = 1;
      stack.push([a, best], [best, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

// ---------------------------------------------------------------------------
// Schneider (Graphics Gems I) cubic Bézier fitting
// ---------------------------------------------------------------------------

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const addv = (a, b) => [a[0] + b[0], a[1] + b[1]];
const mul = (a, s) => [a[0] * s, a[1] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const norm = (a) => {
  const l = Math.hypot(a[0], a[1]) || 1e-9;
  return [a[0] / l, a[1] / l];
};
const bez = (c, t) => {
  const u = 1 - t;
  return [
    u * u * u * c[0][0] + 3 * u * u * t * c[1][0] + 3 * u * t * t * c[2][0] + t * t * t * c[3][0],
    u * u * u * c[0][1] + 3 * u * u * t * c[1][1] + 3 * u * t * t * c[2][1] + t * t * t * c[3][1],
  ];
};
const bezD = (c, t) => {
  const u = 1 - t;
  return [
    3 * u * u * (c[1][0] - c[0][0]) + 6 * u * t * (c[2][0] - c[1][0]) + 3 * t * t * (c[3][0] - c[2][0]),
    3 * u * u * (c[1][1] - c[0][1]) + 6 * u * t * (c[2][1] - c[1][1]) + 3 * t * t * (c[3][1] - c[2][1]),
  ];
};
const bezDD = (c, t) => {
  const u = 1 - t;
  return [
    6 * u * (c[2][0] - 2 * c[1][0] + c[0][0]) + 6 * t * (c[3][0] - 2 * c[2][0] + c[1][0]),
    6 * u * (c[2][1] - 2 * c[1][1] + c[0][1]) + 6 * t * (c[3][1] - 2 * c[2][1] + c[1][1]),
  ];
};

function chordParams(pts) {
  const u = [0];
  for (let i = 1; i < pts.length; i++) u.push(u[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const L = u[u.length - 1] || 1;
  return u.map((v) => v / L);
}

function generateBezier(pts, u, t1, t2) {
  const p0 = pts[0];
  const p3 = pts[pts.length - 1];
  let c00 = 0;
  let c01 = 0;
  let c11 = 0;
  let x0 = 0;
  let x1 = 0;
  for (let i = 0; i < pts.length; i++) {
    const t = u[i];
    const b1 = 3 * t * (1 - t) * (1 - t);
    const b2 = 3 * t * t * (1 - t);
    const A1 = mul(t1, b1);
    const A2 = mul(t2, b2);
    c00 += dot(A1, A1);
    c01 += dot(A1, A2);
    c11 += dot(A2, A2);
    const b0 = (1 - t) ** 3;
    const b3 = t ** 3;
    const tmp = sub(pts[i], addv(addv(mul(p0, b0 + b1), mul(p3, b2 + b3)), [0, 0]));
    x0 += dot(A1, tmp);
    x1 += dot(A2, tmp);
  }
  const det = c00 * c11 - c01 * c01;
  let a1 = det ? (x0 * c11 - x1 * c01) / det : 0;
  let a2 = det ? (c00 * x1 - c01 * x0) / det : 0;
  const seg = Math.hypot(p3[0] - p0[0], p3[1] - p0[1]);
  const eps = 1e-6 * seg;
  if (a1 < eps || a2 < eps) {
    a1 = seg / 3;
    a2 = seg / 3;
  }
  return [p0, addv(p0, mul(t1, a1)), addv(p3, mul(t2, a2)), p3];
}

function maxError(pts, c, u) {
  let mx = 0;
  let idx = Math.floor(pts.length / 2);
  for (let i = 1; i < pts.length - 1; i++) {
    const q = bez(c, u[i]);
    const d = (q[0] - pts[i][0]) ** 2 + (q[1] - pts[i][1]) ** 2;
    if (d > mx) { mx = d; idx = i; }
  }
  return [mx, idx];
}

function reparam(pts, u, c) {
  return u.map((t, i) => {
    const d = sub(bez(c, t), pts[i]);
    const d1 = bezD(c, t);
    const d2 = bezDD(c, t);
    const den = dot(d1, d1) + dot(d, d2);
    return den ? Math.min(1, Math.max(0, t - dot(d, d1) / den)) : t;
  });
}

function fitCubic(pts, t1, t2, err, out) {
  if (pts.length === 2) {
    const dist = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]) / 3;
    out.push([pts[0], addv(pts[0], mul(t1, dist)), addv(pts[1], mul(t2, dist)), pts[1]]);
    return;
  }
  let u = chordParams(pts);
  let c = generateBezier(pts, u, t1, t2);
  let [e, split] = maxError(pts, c, u);
  if (e < err) { out.push(c); return; }
  if (e < err * 4) {
    for (let k = 0; k < 6; k++) {
      u = reparam(pts, u, c);
      c = generateBezier(pts, u, t1, t2);
      [e, split] = maxError(pts, c, u);
      if (e < err) { out.push(c); return; }
    }
  }
  split = Math.max(1, Math.min(pts.length - 2, split));
  const tc = norm(sub(pts[split - 1], pts[split + 1]));
  fitCubic(pts.slice(0, split + 1), t1, tc, err, out);
  fitCubic(pts.slice(split), mul(tc, -1), t2, err, out);
}

/** Fit an open polyline with cubic Béziers (max error in px). Returns array of [p0,c1,c2,p3]. */
export function fitBezierOpen(pts, maxErr = 1.0) {
  if (pts.length < 2) return [];
  const t1 = norm(sub(pts[Math.min(2, pts.length - 1)], pts[0]));
  const t2 = norm(sub(pts[Math.max(0, pts.length - 3)], pts[pts.length - 1]));
  const out = [];
  fitCubic(pts, t1, t2, maxErr * maxErr, out);
  return out;
}

/**
 * Fit a closed loop: split at the sharpest corner (or index 0) and fit as an open curve whose
 * end tangents match, so the seam is smooth unless it is a real corner.
 */
export function fitBezierClosed(loop, maxErr = 1.0) {
  const n = loop.length;
  if (n < 4) return [];
  let start = 0;
  let sharp = 1;
  for (let i = 0; i < n; i++) {
    const a = norm(sub(loop[i], loop[(i - 3 + n) % n]));
    const b = norm(sub(loop[(i + 3) % n], loop[i]));
    const c = dot(a, b);
    if (c < sharp) { sharp = c; start = i; }
  }
  const pts = [...loop.slice(start), ...loop.slice(0, start), loop[start]];
  if (sharp > 0.5) {
    // smooth loop: shared tangent at the seam
    const t = norm(sub(loop[(start + 2) % n], loop[(start - 2 + n) % n]));
    const out = [];
    fitCubic(pts, t, mul(t, -1), maxErr * maxErr, out);
    return out;
  }
  return fitBezierOpen(pts, maxErr);
}

export function beziersToPath(curves, { closed = false, dp = 1, offset = [0, 0], scale = 1 } = {}) {
  if (!curves.length) return '';
  const f = (p) => `${((p[0] + offset[0]) * scale).toFixed(dp)} ${((p[1] + offset[1]) * scale).toFixed(dp)}`;
  let d = `M ${f(curves[0][0])}`;
  for (const c of curves) d += ` C ${f(c[1])} ${f(c[2])} ${f(c[3])}`;
  return closed ? `${d} Z` : d;
}

// ---------------------------------------------------------------------------
// Centerlines: Zhang–Suen thinning + skeleton graph walk -> open polylines
// ---------------------------------------------------------------------------

export function thin(m) {
  const { w, h } = m;
  const d = m.d.slice();
  const P = (x, y) => (x >= 0 && y >= 0 && x < w && y < h ? d[y * w + x] : 0);
  let changed = true;
  while (changed) {
    changed = false;
    for (const step of [0, 1]) {
      const del = [];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (!d[y * w + x]) continue;
        const p2 = P(x, y - 1); const p3 = P(x + 1, y - 1); const p4 = P(x + 1, y); const p5 = P(x + 1, y + 1);
        const p6 = P(x, y + 1); const p7 = P(x - 1, y + 1); const p8 = P(x - 1, y); const p9 = P(x - 1, y - 1);
        const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
        if (B < 2 || B > 6) continue;
        const seq = [p2, p3, p4, p5, p6, p7, p8, p9, p2];
        let A = 0;
        for (let k = 0; k < 8; k++) if (!seq[k] && seq[k + 1]) A++;
        if (A !== 1) continue;
        if (step === 0 ? p2 * p4 * p6 || p4 * p6 * p8 : p2 * p4 * p8 || p2 * p6 * p8) continue;
        del.push(y * w + x);
      }
      if (del.length) changed = true;
      for (const i of del) d[i] = 0;
    }
  }
  return { w, h, d };
}

/**
 * Walk a 1px skeleton into polylines split at endpoints & junctions.
 * Neighbourhood = 4-neighbours + diagonals that are NOT already reachable through a shared
 * 4-neighbour, so staircase steps don't masquerade as junctions.
 */
export function skeletonPaths(sk, { minLen = 4 } = {}) {
  const { w, h, d } = sk;
  const on = (x, y) => x >= 0 && y >= 0 && x < w && y < h && d[y * w + x];
  const nbrs = (i) => {
    const x = i % w;
    const y = (i / w) | 0;
    const out = [];
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (on(x + dx, y + dy)) out.push((y + dy) * w + x + dx);
    for (const [dx, dy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      if (!on(x + dx, y + dy)) continue;
      if (on(x + dx, y) || on(x, y + dy)) continue;
      out.push((y + dy) * w + x + dx);
    }
    return out;
  };
  const deg = new Uint8Array(w * h);
  for (let i = 0; i < d.length; i++) if (d[i]) deg[i] = nbrs(i).length;
  const visited = new Set();
  const ek = (a, b) => (a < b ? a * 4294967 + b : b * 4294967 + a);
  const paths = [];
  const walk = (s, n1) => {
    const path = [s, n1];
    visited.add(ek(s, n1));
    let prev = s;
    let cur = n1;
    while (deg[cur] === 2) {
      const nx = nbrs(cur).find((q) => q !== prev && !visited.has(ek(cur, q)));
      if (nx === undefined) break;
      visited.add(ek(cur, nx));
      path.push(nx);
      prev = cur;
      cur = nx;
    }
    return path;
  };
  for (let i = 0; i < d.length; i++) {
    if (!d[i] || deg[i] === 2) continue;
    for (const n1 of nbrs(i)) if (!visited.has(ek(i, n1))) paths.push({ pts: walk(i, n1), closed: false });
  }
  // Pure cycles (every pixel degree 2): walk until we come back to the start
  for (let i = 0; i < d.length; i++) {
    if (!d[i] || deg[i] !== 2) continue;
    const ns = nbrs(i).filter((q) => !visited.has(ek(i, q)));
    if (!ns.length) continue;
    const p = walk(i, ns[0]);
    const last = p[p.length - 1];
    const closed = nbrs(last).includes(i);
    if (closed) visited.add(ek(last, i));
    paths.push({ pts: p, closed });
  }
  return paths
    .map(({ pts, closed }) => ({ pts: pts.map((i) => [(i % w) + 0.5, ((i / w) | 0) + 0.5]), closed }))
    .filter((p) => p.pts.length >= minLen);
}
