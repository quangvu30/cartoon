/**
 * Raster utilities for reference-sheet tracing (pure JS on top of sharp raw buffers).
 *
 * Image  = { w, h, rgb: Uint8Array(w*h*3) }
 * Mask   = { w, h, d: Uint8Array(w*h) }  (0/1)
 * Labels = { w, h, d: Int32Array(w*h), count }
 */
import sharp from 'sharp';

export async function loadCrop(file, box = null, { scale = 1 } = {}) {
  let img = sharp(file);
  if (box) img = img.extract({ left: box.x, top: box.y, width: box.w, height: box.h });
  if (scale !== 1) {
    const meta = box ?? (await sharp(file).metadata());
    img = sharp(await img.png().toBuffer()).resize(Math.round((box?.w ?? meta.width) * scale), null, { kernel: 'lanczos3' });
  }
  const { data, info } = await img.removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { w: info.width, h: info.height, rgb: new Uint8Array(data) };
}

export const newMask = (w, h) => ({ w, h, d: new Uint8Array(w * h) });

export function luma(img) {
  const out = new Uint8Array(img.w * img.h);
  for (let i = 0; i < out.length; i++) {
    out[i] = Math.round(0.299 * img.rgb[3 * i] + 0.587 * img.rgb[3 * i + 1] + 0.114 * img.rgb[3 * i + 2]);
  }
  return out;
}

/** HSV-ish saturation & hue (deg) per pixel. */
export function hueSat(img) {
  const n = img.w * img.h;
  const hue = new Float32Array(n);
  const sat = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const r = img.rgb[3 * i] / 255;
    const g = img.rgb[3 * i + 1] / 255;
    const b = img.rgb[3 * i + 2] / 255;
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const c = mx - mn;
    sat[i] = mx === 0 ? 0 : c / mx;
    let h = 0;
    if (c > 1e-6) {
      if (mx === r) h = ((g - b) / c) % 6;
      else if (mx === g) h = (b - r) / c + 2;
      else h = (r - g) / c + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    hue[i] = h;
  }
  return { hue, sat };
}

export function maskFrom(w, h, pred) {
  const m = newMask(w, h);
  for (let i = 0; i < w * h; i++) m.d[i] = pred(i) ? 1 : 0;
  return m;
}

export function maskOp(a, b, op) {
  const m = newMask(a.w, a.h);
  for (let i = 0; i < m.d.length; i++) {
    m.d[i] = op === 'and' ? a.d[i] & b.d[i] : op === 'or' ? a.d[i] | b.d[i] : op === 'sub' ? a.d[i] & (1 - b.d[i]) : 0;
  }
  return m;
}

export const invert = (a) => ({ w: a.w, h: a.h, d: a.d.map((v) => 1 - v) });
export const countMask = (a) => a.d.reduce((s, v) => s + v, 0);

/** Binary dilation / erosion with a disk of radius r (separable-ish via offsets list). */
function diskOffsets(r) {
  const offs = [];
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dy * dy <= r * r + r * 0.5) offs.push([dx, dy]);
  return offs;
}
export function dilate(m, r) {
  if (r <= 0) return { ...m, d: m.d.slice() };
  const out = newMask(m.w, m.h);
  const offs = diskOffsets(r);
  for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) {
    if (!m.d[y * m.w + x]) continue;
    for (const [dx, dy] of offs) {
      const X = x + dx;
      const Y = y + dy;
      if (X >= 0 && Y >= 0 && X < m.w && Y < m.h) out.d[Y * m.w + X] = 1;
    }
  }
  return out;
}
export const erode = (m, r) => invert(dilate(invert(m), r));
export const close = (m, r) => erode(dilate(m, r), r);
export const open = (m, r) => dilate(erode(m, r), r);

/** 4-connected flood fill from seeds over pixels where passable(i) is true. */
export function flood(w, h, seeds, passable) {
  const m = newMask(w, h);
  const stack = [];
  for (const i of seeds) if (passable(i) && !m.d[i]) { m.d[i] = 1; stack.push(i); }
  while (stack.length) {
    const i = stack.pop();
    const x = i % w;
    const y = (i / w) | 0;
    const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
    for (const j of nb) if (j >= 0 && !m.d[j] && passable(j)) { m.d[j] = 1; stack.push(j); }
  }
  return m;
}

export function borderSeeds(w, h) {
  const s = [];
  for (let x = 0; x < w; x++) s.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) s.push(y * w, y * w + w - 1);
  return s;
}

/** Fill holes: everything not reachable from the border through 0-pixels. */
export function fillHoles(m) {
  const outside = flood(m.w, m.h, borderSeeds(m.w, m.h), (i) => !m.d[i]);
  return invert(outside);
}

/** 4-connected component labelling of mask pixels. */
export function label(m) {
  const lab = new Int32Array(m.w * m.h).fill(-1);
  const comps = [];
  for (let i = 0; i < lab.length; i++) {
    if (!m.d[i] || lab[i] >= 0) continue;
    const id = comps.length;
    const stack = [i];
    lab[i] = id;
    let n = 0;
    let sx = 0;
    let sy = 0;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -1;
    let y1 = -1;
    while (stack.length) {
      const j = stack.pop();
      const x = j % m.w;
      const y = (j / m.w) | 0;
      n++;
      sx += x;
      sy += y;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
      const nb = [x > 0 ? j - 1 : -1, x < m.w - 1 ? j + 1 : -1, y > 0 ? j - m.w : -1, y < m.h - 1 ? j + m.w : -1];
      for (const k of nb) if (k >= 0 && m.d[k] && lab[k] < 0) { lab[k] = id; stack.push(k); }
    }
    comps.push({ id, area: n, cx: sx / n, cy: sy / n, bbox: [x0, y0, x1, y1] });
  }
  return { w: m.w, h: m.h, d: lab, comps };
}

export function componentMask(lab, ids) {
  const set = new Set(Array.isArray(ids) ? ids : [ids]);
  const m = newMask(lab.w, lab.h);
  for (let i = 0; i < m.d.length; i++) m.d[i] = set.has(lab.d[i]) ? 1 : 0;
  return m;
}

/** Inpaint masked pixels (onion peel, average of known 8-neighbours). */
export function inpaint(img, hole) {
  const { w, h } = img;
  const rgb = img.rgb.slice();
  const known = new Uint8Array(w * h);
  for (let i = 0; i < known.length; i++) known[i] = hole.d[i] ? 0 : 1;
  let remaining = countMask(hole);
  let guard = 0;
  while (remaining > 0 && guard++ < 200) {
    const updates = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (known[i]) continue;
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx;
        const Y = y + dy;
        if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const j = Y * w + X;
        if (!known[j]) continue;
        r += rgb[3 * j];
        g += rgb[3 * j + 1];
        b += rgb[3 * j + 2];
        n++;
      }
      if (n >= 2) updates.push([i, r / n, g / n, b / n]);
    }
    if (!updates.length) break;
    for (const [i, r, g, b] of updates) {
      rgb[3 * i] = r;
      rgb[3 * i + 1] = g;
      rgb[3 * i + 2] = b;
      known[i] = 1;
      remaining--;
    }
  }
  return { w, h, rgb };
}

/** Mean colour of an image under a mask. */
export function meanColor(img, m) {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let i = 0; i < m.d.length; i++) {
    if (!m.d[i]) continue;
    r += img.rgb[3 * i];
    g += img.rgb[3 * i + 1];
    b += img.rgb[3 * i + 2];
    n++;
  }
  const hx = (v) => Math.round(v / Math.max(1, n)).toString(16).padStart(2, '0');
  return `#${hx(r)}${hx(g)}${hx(b)}`.toUpperCase();
}

/** Chamfer distance transform (distance to nearest mask pixel), 3-4 metric / 3 ≈ px. */
export function distanceTo(m) {
  const { w, h } = m;
  const INF = 1e9;
  const d = new Float32Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = m.d[i] ? 0 : INF;
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? INF : d[y * w + x]);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    d[i] = Math.min(d[i], at(x - 1, y) + 3, at(x, y - 1) + 3, at(x - 1, y - 1) + 4, at(x + 1, y - 1) + 4);
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x;
    d[i] = Math.min(d[i], at(x + 1, y) + 3, at(x, y + 1) + 3, at(x + 1, y + 1) + 4, at(x - 1, y + 1) + 4);
  }
  for (let i = 0; i < d.length; i++) d[i] /= 3;
  return d;
}

// ---------------------------------------------------------------------------
// Debug output
// ---------------------------------------------------------------------------

export async function saveGray(arr, w, h, file) {
  await sharp(Buffer.from(arr), { raw: { width: w, height: h, channels: 1 } }).png().toFile(file);
}
export async function saveMask(m, file, { invertColors = true } = {}) {
  const g = new Uint8Array(m.w * m.h);
  for (let i = 0; i < g.length; i++) g[i] = m.d[i] ? (invertColors ? 0 : 255) : invertColors ? 255 : 0;
  await saveGray(g, m.w, m.h, file);
}
export async function saveRgb(img, file) {
  await sharp(Buffer.from(img.rgb), { raw: { width: img.w, height: img.h, channels: 3 } }).png().toFile(file);
}

/** Colour-coded label map (+ background), deterministic palette. */
export async function saveLabels(lab, file, { bg = [255, 255, 255], lineMask = null } = {}) {
  const rgb = new Uint8Array(lab.w * lab.h * 3);
  const col = (id) => {
    const a = (id * 137.508) % 360;
    const h = a / 60;
    const c = 0.55;
    const x = c * (1 - Math.abs((h % 2) - 1));
    const [r, g, b] = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
    return [r, g, b].map((v) => Math.round((v + 0.35) * 255));
  };
  for (let i = 0; i < lab.d.length; i++) {
    const c = lineMask && lineMask.d[i] ? [40, 30, 30] : lab.d[i] >= 0 ? col(lab.d[i]) : bg;
    rgb[3 * i] = c[0];
    rgb[3 * i + 1] = c[1];
    rgb[3 * i + 2] = c[2];
  }
  await sharp(Buffer.from(rgb), { raw: { width: lab.w, height: lab.h, channels: 3 } }).png().toFile(file);
}
