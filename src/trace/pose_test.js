/**
 * pose_test — stress a traced rig (rigs/<char>_traced/rig.json from assemble.js) with FK poses
 * and write a labelled contact sheet, so skinning artefacts (elbow/knee pinching, ear tearing,
 * seams between pieces) are visible before the rig is used in a scene.
 *
 *   node src/trace/pose_test.js rigs/cuu_traced [--poses=rest,wave,...]
 *
 * Bone names follow assemble.js: torso, chest, head, ear_<s>, arm_<s>_upper, arm_<s>_forearm,
 * hand_<s>, leg_<s>_upper, leg_<s>_lower, foot_<s>. "left" = the limb on the viewer's left.
 * Rotation is in degrees, SVG convention (positive = clockwise on screen).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { Resvg } from '@resvg/resvg-js';
import { evaluateFrame } from '../core/evaluator.js';
import { renderRigCharacter } from '../core/character_renderer.js';

const args = process.argv.slice(2);
const dir = args.find((a) => !a.startsWith('--'));
if (!dir) throw new Error('usage: node src/trace/pose_test.js <rig dir> [--poses=a,b]');
const want = (args.find((a) => a.startsWith('--poses=')) ?? '').slice(8).split(',').filter(Boolean);
const rig = JSON.parse(await fs.readFile(path.join(dir, 'rig.json'), 'utf8'));
const parts = JSON.parse(await fs.readFile(path.join(dir, 'parts.json'), 'utf8'));
const has = (b) => !!rig.bones[b];
const pick = (o) => Object.fromEntries(Object.entries(o).filter(([b]) => has(b)).map(([b, v]) => [b, [{ t: 0, ...v }]]));

const POSES = {
  rest: {},
  wave: {
    arm_right_upper: { rot: -75 }, arm_right_forearm: { rot: -30 }, hand_right: { rot: -10 },
    arm_left_upper: { rot: -10 }, head: { rot: 7 }, ear_left: { rot: -12 }, ear_right: { rot: 14 },
  },
  cheer: {
    arm_left_upper: { rot: 100 }, arm_left_forearm: { rot: 25 },
    arm_right_upper: { rot: -100 }, arm_right_forearm: { rot: -25 },
    body_root: { dy: -14 }, ear_left: { rot: 22 }, ear_right: { rot: -22 },
  },
  walk: {
    leg_left_upper: { rot: 20 }, leg_left_lower: { rot: -26 }, foot_left: { rot: 8 },
    leg_right_upper: { rot: -14 }, leg_right_lower: { rot: 6 },
    arm_left_upper: { rot: -18 }, arm_right_upper: { rot: -18 }, arm_left_forearm: { rot: -15 }, arm_right_forearm: { rot: 12 },
    body_root: { dy: -5 }, chest: { rot: -3 },
  },
  ears_tilt: {
    head: { rot: -12 }, chest: { rot: -4 }, ear_left: { rot: -18 }, ear_right: { rot: -18 },
  },
  squish: {
    torso: { sx: 1.1, sy: 0.88 }, head: { dy: 6 }, ear_left: { rot: 18 }, ear_right: { rot: -18 },
    arm_left_upper: { rot: 20 }, arm_right_upper: { rot: -20 },
  },
};

const names = want.length ? want : Object.keys(POSES);
const W = rig.canvas.width;
const H = rig.canvas.height;
const tiles = [];
for (const name of names) {
  const pose = POSES[name];
  if (!pose) throw new Error(`unknown pose ${name} (have: ${Object.keys(POSES).join(', ')})`);
  const st = evaluateFrame(rig, { tracks: pick(pose), ik_tracks: {} }, 0);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="100%" height="100%" fill="#FBF6EA"/>${renderRigCharacter(rig, parts, st, { idPrefix: `${name}_` })}<text x="16" y="34" font-family="DejaVu Sans" font-size="24" font-weight="700" fill="#5A3E33">${name}</text></svg>`;
  const png = new Resvg(svg).render().asPng(); // asPng once per tile; never read .pixels in a loop
  tiles.push(Buffer.from(png));
}
const cols = Math.min(3, tiles.length);
const rows = Math.ceil(tiles.length / cols);
const out = path.join(dir, 'pose_test.png');
await sharp({ create: { width: W * cols, height: H * rows, channels: 3, background: '#fff' } })
  .composite(tiles.map((input, i) => ({ input, left: (i % cols) * W, top: Math.floor(i / cols) * H })))
  .png()
  .toFile(out);
console.log(`[pose_test] ${names.join(', ')} -> ${out}`);
