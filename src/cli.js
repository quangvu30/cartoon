import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { decomposeAndRig } from './ingest/decomposer.js';
import { generateTimeline } from './cloud/art_director.js';
import { evaluateFrame } from './core/evaluator.js';
import { composeFrameSvg } from './core/svg_composer.js';
import { renderContactSheet, renderSvgFrames } from './render/gpu_renderer.js';
import { exportMp4 } from './render/video_exporter.js';
import { exportAnimatedSvgHtml } from './exporters/svg_gsap.js';

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) args[k] = true;
      else {
        args[k] = next;
        i++;
      }
    } else {
      args._.push(a);
    }
  }
  return args;
}

async function loadRig(rigDir) {
  const rig = JSON.parse(await fs.readFile(path.join(rigDir, 'rig.json'), 'utf8'));
  const parts = JSON.parse(await fs.readFile(path.join(rigDir, 'parts.json'), 'utf8'));
  return { rig, parts };
}

async function cmdRig(args) {
  const input = args.input;
  if (!input) throw new Error('--input <image_path> is required');
  const id = args.id || path.basename(input, path.extname(input));
  const outDir = args.out || path.join('rigs', id);
  const { rig, parts } = await decomposeAndRig({
    imagePath: input,
    outDir,
    characterId: id,
    useCloud: Boolean(args.cloud),
  });

  // Render rest-pose preview SVG & PNG
  const restState = evaluateFrame(rig, { tracks: {}, ik_tracks: {} }, 0);
  const restSvg = composeFrameSvg(rig, parts, restState);
  await fs.writeFile(path.join(outDir, 'rest.svg'), restSvg);
  await renderSvgFrames({
    svgs: [restSvg],
    outDir,
    width: rig.canvas.width,
    height: rig.canvas.height,
    prefix: 'rest_preview_',
  });
  console.log(`[rig] Created rig "${id}" at ${outDir} (profile=${rig.debug_meta?.profile})`);
}

async function cmdAnimate(args) {
  const rigDir = args.rig;
  if (!rigDir) throw new Error('--rig <rig_dir> is required');
  const action = args.action || 'khoanh tay trước ngực';
  const slug = args.name || action.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  const { rig, parts } = await loadRig(rigDir);
  const outDir = args.out || path.join('output', `${rig.character_id}_${slug}`);
  const framesDir = path.join(outDir, 'frames');
  await fs.mkdir(framesDir, { recursive: true });

  const { mode, timeline } = await generateTimeline({
    rig,
    rigParts: parts,
    sourceImagePath: args.source || null,
    action,
    workDir: outDir,
    useCloud: Boolean(args.cloud),
  });

  await fs.writeFile(path.join(outDir, 'timeline_ir.json'), JSON.stringify(timeline, null, 2));

  const fps = timeline.fps ?? 30;
  const duration = timeline.duration ?? 1.8;
  const totalFrames = Math.max(2, Math.round(duration * fps));
  const svgs = [];

  for (let i = 0; i < totalFrames; i++) {
    const t = (i / (totalFrames - 1)) * duration;
    const state = evaluateFrame(rig, timeline, t);
    svgs.push(composeFrameSvg(rig, parts, state));
  }

  const { backendUsed, framePaths } = await renderSvgFrames({
    svgs,
    outDir: framesDir,
    width: rig.canvas.width,
    height: rig.canvas.height,
    backend: args.backend || process.env.RENDER_BACKEND || 'gpu',
  });

  const mp4Path = path.join(outDir, 'output.mp4');
  const { codecUsed } = await exportMp4({
    framesDir,
    fps,
    outPath: mp4Path,
  });

  // Also emit extensible animated SVG/HTML preview
  const animHtml = exportAnimatedSvgHtml(rig, parts, timeline);
  await fs.writeFile(path.join(outDir, 'animated_svg.html'), animHtml);

  // Contact sheet of 5 key timestamps for instant visual verification
  const pickIdx = [0, 0.25, 0.5, 0.75, 1.0].map((u) => Math.min(framePaths.length - 1, Math.round(u * (framePaths.length - 1))));
  const stripPath = await renderContactSheet({
    framePaths: pickIdx.map((i) => framePaths[i]),
    outPath: path.join(outDir, 'contact_sheet.png'),
    sharp,
  });

  console.log(JSON.stringify({
    character: rig.character_id,
    action,
    plannerMode: mode,
    renderBackend: backendUsed,
    videoCodec: codecUsed,
    frames: framePaths.length,
    mp4: mp4Path,
    contactSheet: stripPath,
    animatedSvgHtml: path.join(outDir, 'animated_svg.html'),
  }, null, 2));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  if (cmd === 'rig') return cmdRig(args);
  if (cmd === 'animate') return cmdAnimate(args);

  console.log(`Usage:
  node src/cli.js rig --input assets/input1.jpg --id input1 [--cloud]
  node src/cli.js animate --rig rigs/input1 --action "khoanh tay trước ngực" [--source assets/input1.jpg] [--cloud]`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
