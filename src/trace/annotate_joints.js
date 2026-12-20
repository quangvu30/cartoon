/**
 * Draw numbered joint markers from a traced crop (output/trace/<char>/<name>/data.json) over its
 * crop image, so joints can be named in the assembly config.
 *   node src/trace/annotate_joints.js output/trace/cuu/front [out.png]
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
const dir = process.argv[2];
const out = process.argv[3] ?? path.join(dir, 'joints_annotated.png');
const data = JSON.parse(await fs.readFile(path.join(dir, 'data.json'), 'utf8'));
const meta = await sharp(path.join(dir, '01_crop.png')).metadata();
const k = meta.width / data.box_original_px.w;
const marks = data.joints.map((j, i) => {
  const x = j.x * k;
  const y = j.y * k;
  const c = j.kind === 'cyan' ? '#0891B2' : '#C026D3';
  return `<circle cx="${x}" cy="${y}" r="${5 * k / 2}" fill="none" stroke="${c}" stroke-width="2"/><text x="${x + 7}" y="${y - 5}" font-family="DejaVu Sans" font-size="${9 * k}" font-weight="700" fill="#111" stroke="#fff" stroke-width="3" paint-order="stroke">${i}</text>`;
});
const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${meta.width}" height="${meta.height}">${marks.join('')}</svg>`);
await sharp(path.join(dir, '01_crop.png')).composite([{ input: svg }]).png().toFile(out);
console.log(out);
console.log(data.joints.map((j, i) => `${i}: (${j.x}, ${j.y}) ${j.kind}${j.end ? ' end' : ''}${j.marker ? ' marker' : ''}`).join('\n'));
