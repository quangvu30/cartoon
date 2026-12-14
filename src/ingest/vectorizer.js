/**
 * Pure JS Marching-Squares + RDP + Midpoint Quadratic Bezier SVG Vectorizer
 * for flat-color cartoon masks and quantized color regions.
 */

function perpDist(pt, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return Math.hypot(pt[0] - a[0], pt[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / lenSq));
  return Math.hypot(pt[0] - (a[0] + t * dx), pt[1] - (a[1] + t * dy));
}

function rdpClosed(pts, epsilon) {
  if (pts.length <= 4) return pts;
  const rdpOpen = (arr) => {
    if (arr.length <= 2) return arr;
    let maxD = 0;
    let idx = 0;
    const end = arr.length - 1;
    for (let i = 1; i < end; i++) {
      const d = perpDist(arr[i], arr[0], arr[end]);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD > epsilon) {
      const left = rdpOpen(arr.slice(0, idx + 1));
      const right = rdpOpen(arr.slice(idx));
      return [...left.slice(0, -1), ...right];
    }
    return [arr[0], arr[end]];
  };

  const mid = Math.floor(pts.length / 2);
  const firstHalf = rdpOpen(pts.slice(0, mid + 1));
  const secondHalf = rdpOpen([...pts.slice(mid), pts[0]]);
  return [...firstHalf.slice(0, -1), ...secondHalf.slice(0, -1)];
}

/**
 * Extract closed contour loops from a binary mask (Uint8Array of 0/1, width w, height h).
 * Traces directed boundary edges of foreground pixels so every loop is manifold and closed.
 */
export function traceBinaryMaskLoops(mask, w, h) {
  const get = (x, y) => (x >= 0 && x < w && y >= 0 && y < h ? mask[y * w + x] : 0);

  // Directed boundary edges between grid vertices (0..w, 0..h)
  // Foreground pixel (x,y) is kept on the RIGHT side of each directed edge.
  const adj = new Map();
  const addEdge = (x1, y1, x2, y2) => {
    const k = `${x1},${y1}`;
    let list = adj.get(k);
    if (!list) {
      list = [];
      adj.set(k, list);
    }
    list.push([x2, y2]);
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!get(x, y)) continue;
      if (!get(x, y - 1)) addEdge(x, y, x + 1, y);       // top edge -> right
      if (!get(x + 1, y)) addEdge(x + 1, y, x + 1, y + 1); // right edge -> down
      if (!get(x, y + 1)) addEdge(x + 1, y + 1, x, y + 1); // bottom edge -> left
      if (!get(x - 1, y)) addEdge(x, y + 1, x, y);       // left edge -> up
    }
  }

  const loops = [];
  for (const [startKey, startTargets] of adj.entries()) {
    while (startTargets.length > 0) {
      const [sx, sy] = startKey.split(',').map(Number);
      const next = startTargets.pop();
      const loop = [[sx, sy], next];
      let cx = next[0];
      let cy = next[1];
      let prevDx = cx - sx;
      let prevDy = cy - sy;

      let guard = 0;
      while ((cx !== sx || cy !== sy) && guard++ < (w + 2) * (h + 2) * 2) {
        const list = adj.get(`${cx},${cy}`);
        if (!list || list.length === 0) break;
        // Prefer turning right or straight to keep outer/hole loops clean
        let pickIdx = 0;
        if (list.length > 1) {
          let bestScore = -Infinity;
          for (let i = 0; i < list.length; i++) {
            const dx = list[i][0] - cx;
            const dy = list[i][1] - cy;
            const cross = prevDx * dy - prevDy * dx; // >0 means right turn in y-down coords
            const dot = prevDx * dx + prevDy * dy;
            const score = cross * 2 + dot;
            if (score > bestScore) {
              bestScore = score;
              pickIdx = i;
            }
          }
        }
        const nxt = list.splice(pickIdx, 1)[0];
        prevDx = nxt[0] - cx;
        prevDy = nxt[1] - cy;
        cx = nxt[0];
        cy = nxt[1];
        if (cx !== sx || cy !== sy) loop.push([cx, cy]);
      }

      if (loop.length >= 4) {
        // Remove collinear straight segments
        const simplified = [];
        for (let i = 0; i < loop.length; i++) {
          const p0 = loop[(i - 1 + loop.length) % loop.length];
          const p1 = loop[i];
          const p2 = loop[(i + 1) % loop.length];
          const cross = (p1[0] - p0[0]) * (p2[1] - p1[1]) - (p1[1] - p0[1]) * (p2[0] - p1[0]);
          if (cross !== 0) simplified.push(p1);
        }
        if (simplified.length >= 3) loops.push(simplified);
      }
    }
  }
  return loops;
}

function polygonArea(pts) {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area * 0.5;
}

/**
 * Convert closed point loop into smooth Quadratic Bezier SVG subpath.
 */
export function loopToSmoothPath(pts, { epsilon = 1.6, minArea = 16, offsetX = 0, offsetY = 0 } = {}) {
  if (Math.abs(polygonArea(pts)) < minArea) return '';
  let simp = rdpClosed(pts, epsilon);
  if (simp.length < 3) return '';

  simp = simp.map(([x, y]) => [x + offsetX, y + offsetY]);
  const r = (n) => Number(n.toFixed(1));
  const n = simp.length;
  const mid = (a, b) => [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];

  const firstMid = mid(simp[n - 1], simp[0]);
  let d = `M ${r(firstMid[0])} ${r(firstMid[1])}`;
  for (let i = 0; i < n; i++) {
    const p = simp[i];
    const m = mid(p, simp[(i + 1) % n]);
    d += ` Q ${r(p[0])} ${r(p[1])} ${r(m[0])} ${r(m[1])}`;
  }
  return d + ' Z';
}

/**
 * Vectorize a binary mask into a single SVG <path d="..." fill-rule="evenodd" />.
 */
export function maskToSvgPathD(mask, w, h, options = {}) {
  const loops = traceBinaryMaskLoops(mask, w, h);
  const subpaths = loops
    .map((loop) => loopToSmoothPath(loop, options))
    .filter(Boolean);
  return subpaths.join(' ');
}
