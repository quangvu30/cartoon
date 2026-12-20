/**
 * Step 0 helper: draw a labelled pixel grid over a reference sheet so crop boxes can be read
 * off precisely (in ORIGINAL image pixels), then view the PNG.
 *   node src/trace/grid_overlay.js <image> <out.png> [step=100] [region x,y,w,h] [scale]
 */
import sharp from 'sharp';
const [file, out, stepArg = '100', regionArg, scaleArg] = process.argv.slice(2);
const step = Number(stepArg);
const meta = await sharp(file).metadata();
const region = regionArg ? regionArg.split(',').map(Number) : [0, 0, meta.width, meta.height];
const [rx, ry, rw, rh] = region;
const scale = Number(scaleArg ?? Math.min(1, 1600 / rw));
const W = Math.round(rw * scale);
const H = Math.round(rh * scale);
const lines = [];
for (let x = Math.ceil(rx / step) * step; x <= rx + rw; x += step) {
  const X = ((x - rx) * scale).toFixed(1);
  lines.push(`<line x1="${X}" y1="0" x2="${X}" y2="${H}" stroke="#E11D48" stroke-width="1" opacity="0.55"/><text x="${Number(X) + 2}" y="12" font-size="11" font-family="DejaVu Sans" fill="#E11D48">${x}</text>`);
}
for (let y = Math.ceil(ry / step) * step; y <= ry + rh; y += step) {
  const Y = ((y - ry) * scale).toFixed(1);
  lines.push(`<line x1="0" y1="${Y}" x2="${W}" y2="${Y}" stroke="#2563EB" stroke-width="1" opacity="0.55"/><text x="2" y="${Number(Y) - 2}" font-size="11" font-family="DejaVu Sans" fill="#2563EB">${y}</text>`);
}
const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${lines.join('')}</svg>`);
await sharp(file).extract({ left: rx, top: ry, width: rw, height: rh }).resize(W, H).composite([{ input: svg }]).png().toFile(out);
console.log(out, { W, H, scale });
