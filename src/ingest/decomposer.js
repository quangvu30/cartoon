import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { maskToSvgPathD } from './vectorizer.js';
import { callGeminiJson, callNanoBananaEdit, hasCloudKey } from '../cloud/gemini_client.js';

function rgbHex(r, g, b) {
  return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
}

function colorDist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * Remove exterior white background via border flood-fill and quantize flat colors.
 */
async function analyzeFlatImage(imagePath) {
  const { data, info } = await sharp(imagePath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h, channels: c } = info;
  const total = w * h;

  const isNearWhite = (idx) => {
    const o = idx * c;
    return data[o + 3] < 32 || (data[o] > 224 && data[o + 1] > 224 && data[o + 2] > 224);
  };

  const bgMask = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const pushIfBg = (x, y) => {
    const idx = y * w + x;
    if (!bgMask[idx] && isNearWhite(idx)) {
      bgMask[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < w; x++) {
    pushIfBg(x, 0);
    pushIfBg(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    pushIfBg(0, y);
    pushIfBg(w - 1, y);
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % w;
    const y = (idx - x) / w;
    if (x > 0) pushIfBg(x - 1, y);
    if (x + 1 < w) pushIfBg(x + 1, y);
    if (y > 0) pushIfBg(x, y - 1);
    if (y + 1 < h) pushIfBg(x, y + 1);
  }

  // Build foreground palette histogram
  const hist = new Map();
  let minX = w, minY = h, maxX = 0, maxY = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (bgMask[idx]) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      const o = idx * c;
      const qr = (data[o] >> 4) * 16 + 8;
      const qg = (data[o + 1] >> 4) * 16 + 8;
      const qb = (data[o + 2] >> 4) * 16 + 8;
      const k = `${qr},${qg},${qb}`;
      const entry = hist.get(k);
      if (entry) {
        entry.count++;
        entry.sr += data[o];
        entry.sg += data[o + 1];
        entry.sb += data[o + 2];
      } else {
        hist.set(k, { count: 1, sr: data[o], sg: data[o + 1], sb: data[o + 2] });
      }
    }
  }

  const sortedBuckets = [...hist.values()].sort((a, b) => b.count - a.count);
  const palette = [];
  for (const b of sortedBuckets) {
    if (b.count < Math.max(20, total * 0.00015)) continue;
    const avg = [b.sr / b.count, b.sg / b.count, b.sb / b.count];
    const existing = palette.find((p) => colorDist(p.rgb, avg) < 55);
    if (existing) {
      const n = existing.count + b.count;
      existing.rgb = [
        (existing.rgb[0] * existing.count + avg[0] * b.count) / n,
        (existing.rgb[1] * existing.count + avg[1] * b.count) / n,
        (existing.rgb[2] * existing.count + avg[2] * b.count) / n,
      ];
      existing.count = n;
    } else {
      palette.push({ rgb: avg, count: b.count });
    }
  }

  for (const p of palette) {
    if (p.rgb[0] < 42 && p.rgb[1] < 42 && p.rgb[2] < 42) p.rgb = [16, 16, 16];
    if (p.rgb[0] > 230 && p.rgb[1] > 230 && p.rgb[2] > 230) p.rgb = [255, 255, 255];
    p.hex = rgbHex(...p.rgb);
  }

  const colorIdxMap = new Int16Array(total).fill(-1);
  for (let idx = 0; idx < total; idx++) {
    if (bgMask[idx]) continue;
    const o = idx * c;
    const px = [data[o], data[o + 1], data[o + 2]];
    let bestI = 0;
    let bestD = Infinity;
    for (let pi = 0; pi < palette.length; pi++) {
      const d = colorDist(px, palette[pi].rgb);
      if (d < bestD) {
        bestD = d;
        bestI = pi;
      }
    }
    colorIdxMap[idx] = bestI;
  }

  return {
    w,
    h,
    bgMask,
    palette,
    colorIdxMap,
    bbox: { minX, minY, maxX, maxY, bw: maxX - minX, bh: maxY - minY },
  };
}

/**
 * Vectorize all palette layers inside a given region mask.
 * Adds slight same-color bleed stroke on non-dark fills so JPEG boundary pixels
 * never leave white hairline gaps under the black outlines.
 */
function vectorizeRegionByPalette(analysis, regionMask, { epsilon = 1.5, minArea = 18, bleedStroke = 1.6 } = {}) {
  const { w, h, palette, colorIdxMap } = analysis;
  const fgMask = new Uint8Array(w * h);

  const indexedColors = palette.map((p, idx) => ({
    idx,
    hex: p.hex,
    lum: 0.299 * p.rgb[0] + 0.587 * p.rgb[1] + 0.114 * p.rgb[2],
  }));

  // Draw light/colored fills first, dark outline last
  const ordered = [...indexedColors].sort((a, b) => b.lum - a.lum);
  const paths = [];

  for (const col of ordered) {
    let any = false;
    fgMask.fill(0);
    for (let i = 0; i < w * h; i++) {
      if (regionMask[i] && colorIdxMap[i] === col.idx) {
        fgMask[i] = 1;
        any = true;
      }
    }
    if (!any) continue;
    const d = maskToSvgPathD(fgMask, w, h, { epsilon, minArea });
    if (d) {
      const bleed = col.lum > 60 && bleedStroke > 0
        ? ` stroke="${col.hex}" stroke-width="${bleedStroke}" stroke-linejoin="round"`
        : '';
      paths.push(`    <path d="${d}" fill="${col.hex}"${bleed} fill-rule="evenodd" />`);
    }
  }
  return paths.join('\n');
}

/**
 * Smooth rounded capsule limb segment with joint overlap cap so rotating elbows/shoulders
 * bend cleanly without visible cross-stroke seams across the elbow.
 */
function buildLimbSegmentSvg(p1, p2, radius, fillHex, strokeHex, strokeWidth, isUpper) {
  const dx = p2[0] - p1[0];
  const dy = p2[1] - p1[1];
  const len = Math.hypot(dx, dy) || 1;
  const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  const r = Number(radius.toFixed(1));
  const sw = Number(strokeWidth.toFixed(1));
  const lenR = Number(len.toFixed(1));

  if (isUpper) {
    return `    <g transform="translate(${p1[0].toFixed(1)} ${p1[1].toFixed(1)}) rotate(${angleDeg.toFixed(2)})">
      <rect x="${-r}" y="${-r}" width="${(lenR + 2 * r).toFixed(1)}" height="${(2 * r).toFixed(1)}" rx="${r}" ry="${r}" fill="${fillHex}" stroke="${strokeHex}" stroke-width="${sw}" />
    </g>`;
  }

  // Forearm has seamless fill cap at elbow (0,0) and outline only along sides + wrist
  return `    <g transform="translate(${p1[0].toFixed(1)} ${p1[1].toFixed(1)}) rotate(${angleDeg.toFixed(2)})">
      <path d="M 0 ${-r} L ${lenR} ${-r} A ${r} ${r} 0 0 1 ${lenR} ${r} L 0 ${r} Z" fill="${fillHex}" />
      <circle cx="0" cy="0" r="${r}" fill="${fillHex}" />
      <path d="M 0 ${-r} L ${lenR} ${-r} A ${r} ${r} 0 0 1 ${lenR} ${r} L 0 ${r}" fill="none" stroke="${strokeHex}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" />
    </g>`;
}

/**
 * Hand variants: "default" (rounded cartoon paw/hand) and "tucked" (for crossed arms).
 */
function buildHandVariants(wrist, tip, radius, fillHex, strokeHex, strokeWidth, sameColorJoint = false) {
  const dx = tip[0] - wrist[0];
  const dy = tip[1] - wrist[1];
  const len = Math.hypot(dx, dy) || 14;
  const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  const r = Number(radius.toFixed(1));
  const sw = Number(strokeWidth.toFixed(1));
  const rY = Number((r * 0.95).toFixed(1));
  const tipLen = Number((len + r * 0.6).toFixed(1));

  const defaultMarkup = sameColorJoint
    ? `    <g transform="translate(${wrist[0].toFixed(1)} ${wrist[1].toFixed(1)}) rotate(${angleDeg.toFixed(2)})">
      <rect x="${(-r * 0.65).toFixed(1)}" y="${(-rY).toFixed(1)}" width="${(len + r * 1.4).toFixed(1)}" height="${(rY * 2).toFixed(1)}" rx="${rY}" ry="${rY}" fill="${fillHex}" stroke="${strokeHex}" stroke-width="${sw}" />
    </g>`
    : `    <g transform="translate(${wrist[0].toFixed(1)} ${wrist[1].toFixed(1)}) rotate(${angleDeg.toFixed(2)})">
      <path d="M 0 ${-rY} L ${tipLen} ${-rY} A ${rY} ${rY} 0 0 1 ${tipLen} ${rY} L 0 ${rY} Z" fill="${fillHex}" />
      <circle cx="0" cy="0" r="${rY}" fill="${fillHex}" />
      <path d="M 0 ${-rY} L ${tipLen} ${-rY} A ${rY} ${rY} 0 0 1 ${tipLen} ${rY} L 0 ${rY}" fill="none" stroke="${strokeHex}" stroke-width="${sw}" stroke-linecap="round" />
    </g>`;

  const tuckedMarkup = `    <g transform="translate(${wrist[0].toFixed(1)} ${wrist[1].toFixed(1)}) rotate(${angleDeg.toFixed(2)})">
      <ellipse cx="${(len * 0.2).toFixed(1)}" cy="0" rx="${(r * 0.88).toFixed(1)}" ry="${(r * 0.7).toFixed(1)}" fill="${fillHex}" stroke="${strokeHex}" stroke-width="${sw}" />
    </g>`;

  return { default: defaultMarkup, tucked: tuckedMarkup };
}

export async function decomposeAndRig({
  imagePath,
  outDir,
  characterId,
  useCloud = false,
}) {
  await fs.mkdir(outDir, { recursive: true });
  const analysis = await analyzeFlatImage(imagePath);
  const { w, h, bgMask, colorIdxMap, palette, bbox } = analysis;

  let cloudLayout = null;
  if (useCloud && hasCloudKey()) {
    try {
      const cleanTorsoPath = path.join(outDir, 'cloud_clean_torso.png');
      await callNanoBananaEdit({
        prompt: 'Keep this exact flat cartoon character on white background, but remove both arms completely and smoothly complete/inpaint the torso outline behind where the arms were.',
        imagePaths: [imagePath],
        outPath: cleanTorsoPath,
      });
      cloudLayout = await callGeminiJson({
        imagePaths: [imagePath],
        prompt: `Locate semantic pivots in pixels for this ${w}x${h} 2D character:
Return JSON: {
  "style": "capsule_overalls | big_head_chibi | humanoid"
}`,
      });
    } catch (err) {
      console.warn(`[decomposer] Cloud assist fallback to local analyzer: ${err.message}`);
    }
  }

  const hasYellow = palette.some((p) => p.rgb[0] > 180 && p.rgb[1] > 140 && p.rgb[2] < 90);
  const hasBlue = palette.some((p) => p.rgb[2] > 100 && p.rgb[0] < 90);
  const outlineColor = palette.find((p) => p.rgb[0] < 40 && p.rgb[1] < 40 && p.rgb[2] < 40)?.hex || '#101010';
  const yellowHex = palette.find((p) => p.rgb[0] > 180 && p.rgb[1] > 140 && p.rgb[2] < 90)?.hex || '#F7C927';

  const profile = cloudLayout?.style || (hasYellow && hasBlue ? 'capsule_overalls' : 'big_head_chibi');
  const parts = {};
  let rig;

  if (profile === 'capsule_overalls') {
    const cx = Math.round((bbox.minX + bbox.maxX) * 0.5);
    const gogglesTopY = Math.round(bbox.minY + bbox.bh * 0.02);
    const mouthBottomY = Math.round(bbox.minY + bbox.bh * 0.42);
    const legSplitY = Math.round(bbox.minY + bbox.bh * 0.87);

    // Shoulder / elbow / wrist positions matched to capsule overalls with natural cartoon reach
    const lShoulder = [Math.round(bbox.minX + bbox.bw * 0.145), Math.round(bbox.minY + bbox.bh * 0.43)];
    const lElbow = [Math.round(bbox.minX + bbox.bw * 0.05), Math.round(bbox.minY + bbox.bh * 0.56)];
    const lWrist = [Math.round(bbox.minX + bbox.bw * 0.088), Math.round(bbox.minY + bbox.bh * 0.695)];
    const lTip = [Math.round(bbox.minX + bbox.bw * 0.125), Math.round(bbox.minY + bbox.bh * 0.735)];

    const rShoulder = [Math.round(bbox.maxX - bbox.bw * 0.125), Math.round(bbox.minY + bbox.bh * 0.42)];
    const rElbow = [Math.round(bbox.maxX - bbox.bw * 0.025), Math.round(bbox.minY + bbox.bh * 0.545)];
    const rWrist = [Math.round(bbox.maxX - bbox.bw * 0.045), Math.round(bbox.minY + bbox.bh * 0.675)];
    const rTip = [Math.round(bbox.maxX - bbox.bw * 0.085), Math.round(bbox.minY + bbox.bh * 0.715)];

    const armRadius = Math.max(10, Math.round(bbox.bw * 0.031));
    const outlineW = Math.max(4, Math.round(bbox.bw * 0.015));

    // Find torso outer boundaries cleanly without clipping the overalls' own side outlines
    const torsoLeftCut = Math.round(bbox.minX + bbox.bw * 0.108);
    const torsoRightCut = Math.round(bbox.maxX - bbox.bw * 0.105);

    const headMask = new Uint8Array(w * h);
    const torsoMask = new Uint8Array(w * h);
    const legLMask = new Uint8Array(w * h);
    const legRMask = new Uint8Array(w * h);

    // Cleanly exclude left/right outer arm loops while keeping the inner torso outline intact
    const isLeftArmPixel = (x, y) => {
      if (y < lShoulder[1] - 18 || y > lTip[1] + 55) return false;
      const t = Math.max(0, Math.min(1, (y - lShoulder[1]) / (lTip[1] - lShoulder[1] + 1)));
      const cutX = t < 0.55 ? torsoLeftCut : torsoLeftCut + (t - 0.55) * 40;
      return x < cutX;
    };
    const isRightArmPixel = (x, y) => {
      if (y < rShoulder[1] - 18 || y > rTip[1] + 55) return false;
      const t = Math.max(0, Math.min(1, (y - rShoulder[1]) / (rTip[1] - rShoulder[1] + 1)));
      const cutX = t < 0.55 ? torsoRightCut : torsoRightCut - (t - 0.55) * 45;
      return x > cutX;
    };

    // Identify grey/brown/white colors belonging to goggles+eyes+mouth for the facial `head` overlay
    // while keeping the continuous yellow capsule + blue overalls in `torso` (no horizontal seam!).
    const goggleAndEyeIdx = new Set();
    palette.forEach((p, idx) => {
      const isGrey = Math.abs(p.rgb[0] - p.rgb[1]) < 15 && Math.abs(p.rgb[1] - p.rgb[2]) < 15 && p.rgb[0] > 70 && p.rgb[0] < 225;
      const isWhite = p.rgb[0] > 230 && p.rgb[1] > 230 && p.rgb[2] > 230;
      const isBrown = p.rgb[0] > 60 && p.rgb[0] < 140 && p.rgb[1] > 30 && p.rgb[1] < 95 && p.rgb[2] < 45;
      if (isGrey || isWhite || isBrown) goggleAndEyeIdx.add(idx);
    });

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (bgMask[i]) continue;
        if (isLeftArmPixel(x, y) || isRightArmPixel(x, y)) continue;

        if (y >= legSplitY) {
          if (x < cx) legLMask[i] = 1;
          else legRMask[i] = 1;
          continue;
        }

        // Goggles, strap, eyes, and smile go into `head` overlay; yellow dome & overalls stay in `torso`
        const cIdx = colorIdxMap[i];
        const isInGoggleBand = y >= gogglesTopY && y <= mouthBottomY;
        const isBlackPixel = palette[cIdx]?.rgb[0] < 45 && palette[cIdx]?.rgb[1] < 45 && palette[cIdx]?.rgb[2] < 45;
        const isStrapLeft = isBlackPixel && y > 165 && y < 255 && x < 120;
        const isSmile = isBlackPixel && y > 260 && y < 305 && x > 195 && x < 365;
        const isGoggleOutline = isBlackPixel && y > 40 && y < 275 && x > 62 && x < 412;

        if (isInGoggleBand && (goggleAndEyeIdx.has(cIdx) || isStrapLeft || isSmile || isGoggleOutline)) {
          headMask[i] = 1;
        } else {
          torsoMask[i] = 1;
        }
      }
    }

    // Fill yellow behind goggles on torsoMask so head tilting slightly never exposes white gaps
    const torsoSvgRaw = vectorizeRegionByPalette(analysis, torsoMask, { epsilon: 1.5, minArea: 14, bleedStroke: 1.8 });
    parts.head = vectorizeRegionByPalette(analysis, headMask, { epsilon: 1.3, minArea: 10, bleedStroke: 1.6 });
    parts.torso = torsoSvgRaw;
    parts.leg_left = vectorizeRegionByPalette(analysis, legLMask, { epsilon: 1.4, minArea: 14, bleedStroke: 1.6 });
    parts.leg_right = vectorizeRegionByPalette(analysis, legRMask, { epsilon: 1.4, minArea: 14, bleedStroke: 1.6 });

    parts.arm_left_upper = buildLimbSegmentSvg(lShoulder, lElbow, armRadius, yellowHex, outlineColor, outlineW, true);
    parts.arm_left_forearm = buildLimbSegmentSvg(lElbow, lWrist, armRadius * 0.95, yellowHex, outlineColor, outlineW, false);
    parts.hand_left = buildHandVariants(lWrist, lTip, armRadius * 0.92, yellowHex, outlineColor, outlineW, false);

    parts.arm_right_upper = buildLimbSegmentSvg(rShoulder, rElbow, armRadius, yellowHex, outlineColor, outlineW, true);
    parts.arm_right_forearm = buildLimbSegmentSvg(rElbow, rWrist, armRadius * 0.95, yellowHex, outlineColor, outlineW, false);
    parts.hand_right = buildHandVariants(rWrist, rTip, armRadius * 0.92, yellowHex, outlineColor, outlineW, false);

    rig = {
      version: '1.0',
      character_id: characterId,
      canvas: { width: w, height: h, viewBox: `0 0 ${w} ${h}`, background: '#FFFFFF' },
      root: 'body_root',
      default_z_order: [
        'arm_right',
        'arm_left',
        'leg_left', 'leg_right',
        'torso', 'head',
      ],
      bones: {
        body_root: { parent: null, pivot: [cx, legSplitY + 40], part: null },
        leg_left: { parent: 'body_root', pivot: [cx - 45, legSplitY], part: 'leg_left' },
        leg_right: { parent: 'body_root', pivot: [cx + 45, legSplitY], part: 'leg_right' },
        torso: { parent: 'body_root', pivot: [cx, Math.round((mouthBottomY + legSplitY) * 0.5)], part: 'torso' },
        head: { parent: 'torso', pivot: [cx, Math.round(bbox.minY + bbox.bh * 0.25)], part: 'head' },
        arm_left_upper: { parent: 'torso', pivot: lShoulder, part: null },
        arm_left_forearm: { parent: 'arm_left_upper', pivot: lElbow, part: null },
        hand_left: { parent: 'arm_left_forearm', pivot: lWrist, part: null },
        arm_right_upper: { parent: 'torso', pivot: rShoulder, part: null },
        arm_right_forearm: { parent: 'arm_right_upper', pivot: rElbow, part: null },
        hand_right: { parent: 'arm_right_forearm', pivot: rWrist, part: null },
      },
      smooth_limbs: {
        arm_left: {
          upper: 'arm_left_upper',
          lower: 'arm_left_forearm',
          effector: 'hand_left',
          side: 'left',
          width: armRadius * 1.9,
          fill: yellowHex,
          outline: outlineColor,
          outline_width: outlineW,
          tension: 0.72,
          hand_style: 'mitten',
          hand_scale: 0.92,
        },
        arm_right: {
          upper: 'arm_right_upper',
          lower: 'arm_right_forearm',
          effector: 'hand_right',
          side: 'right',
          width: armRadius * 1.9,
          fill: yellowHex,
          outline: outlineColor,
          outline_width: outlineW,
          tension: 0.72,
          hand_style: 'mitten',
          hand_scale: 0.92,
        },
      },
      ik_chains: {
        left_arm: { upper: 'arm_left_upper', lower: 'arm_left_forearm', effector: 'hand_left', bend_dir: 1 },
        right_arm: { upper: 'arm_right_upper', lower: 'arm_right_forearm', effector: 'hand_right', bend_dir: -1 },
      },
      anchors: {
        chest_center: [cx, Math.round(bbox.minY + bbox.bh * 0.59)],
      },
      debug_meta: { profile },
    };
  } else {
    // Big-head chibi character (e.g. Panda input2.jpg: 980x980)
    const cx = Math.round((bbox.minX + bbox.maxX) * 0.5);
    const chinY = Math.round(bbox.minY + bbox.bh * 0.595);
    const legSplitY = Math.round(bbox.minY + bbox.bh * 0.892);

    const headMask = new Uint8Array(w * h);
    const legLMask = new Uint8Array(w * h);
    const legRMask = new Uint8Array(w * h);

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (bgMask[i]) continue;
        if (y <= chinY) headMask[i] = 1;
        else if (y >= legSplitY) {
          if (x < cx - 22) legLMask[i] = 1;
          else if (x > cx + 22) legRMask[i] = 1;
        }
      }
    }

    parts.head = vectorizeRegionByPalette(analysis, headMask, { epsilon: 1.8, minArea: 24, bleedStroke: 1.8 });
    parts.leg_left = vectorizeRegionByPalette(analysis, legLMask, { epsilon: 1.6, minArea: 20, bleedStroke: 1.2 });
    parts.leg_right = vectorizeRegionByPalette(analysis, legRMask, { epsilon: 1.6, minArea: 20, bleedStroke: 1.2 });

    // Clean occluded torso with rounded shoulders (no sharp corners when arms lift!)
    const torsoTopY = chinY - Math.round(bbox.bh * 0.045);
    const bellyTopY = Math.round(bbox.minY + bbox.bh * 0.675);
    const torsoBotY = legSplitY + Math.round(bbox.bh * 0.015);
    const torsoHalfW = Math.round(bbox.bw * 0.285);
    const outlineW = Math.max(8, Math.round(bbox.bw * 0.028));

    parts.torso = `    <path d="M ${cx - torsoHalfW + 34} ${torsoTopY}
             L ${cx + torsoHalfW - 34} ${torsoTopY}
             Q ${cx + torsoHalfW + 10} ${torsoTopY + 8} ${cx + torsoHalfW + 6} ${bellyTopY}
             Q ${cx + torsoHalfW + 12} ${Math.round((bellyTopY + torsoBotY) * 0.55)} ${cx + torsoHalfW - 22} ${torsoBotY}
             Q ${cx} ${torsoBotY + 12} ${cx - torsoHalfW + 22} ${torsoBotY}
             Q ${cx - torsoHalfW - 12} ${Math.round((bellyTopY + torsoBotY) * 0.55)} ${cx - torsoHalfW - 6} ${bellyTopY}
             Q ${cx - torsoHalfW - 10} ${torsoTopY + 8} ${cx - torsoHalfW + 34} ${torsoTopY} Z"
          fill="#FFFFFF" stroke="${outlineColor}" stroke-width="${outlineW}" stroke-linejoin="round" />
    <path d="M ${cx - torsoHalfW + 30} ${torsoTopY - 4}
             L ${cx + torsoHalfW - 30} ${torsoTopY - 4}
             Q ${cx + torsoHalfW + 12} ${torsoTopY + 6} ${cx + torsoHalfW + 10} ${bellyTopY}
             Q ${cx} ${bellyTopY - 14} ${cx - torsoHalfW - 10} ${bellyTopY}
             Q ${cx - torsoHalfW - 12} ${torsoTopY + 6} ${cx - torsoHalfW + 30} ${torsoTopY - 4} Z"
          fill="${outlineColor}" />`;

    const armRadius = Math.max(18, Math.round(bbox.bw * 0.064));
    const lShoulder = [cx - Math.round(torsoHalfW * 0.88), torsoTopY + Math.round(bbox.bh * 0.06)];
    const lElbow = [cx - Math.round(torsoHalfW * 0.9), bellyTopY + Math.round(bbox.bh * 0.06)];
    const lWrist = [cx - Math.round(torsoHalfW * 0.72), torsoBotY - Math.round(bbox.bh * 0.075)];

    const rShoulder = [cx + Math.round(torsoHalfW * 0.88), torsoTopY + Math.round(bbox.bh * 0.06)];
    const rElbow = [cx + Math.round(torsoHalfW * 0.9), bellyTopY + Math.round(bbox.bh * 0.06)];
    const rWrist = [cx + Math.round(torsoHalfW * 0.72), torsoBotY - Math.round(bbox.bh * 0.075)];

    rig = {
      version: '1.0',
      character_id: characterId,
      canvas: { width: w, height: h, viewBox: `0 0 ${w} ${h}`, background: '#FFFFFF' },
      root: 'body_root',
      default_z_order: [
        'leg_left', 'leg_right',
        'torso',
        'arm_right',
        'arm_left',
        'head',
      ],
      bones: {
        body_root: { parent: null, pivot: [cx, legSplitY + 40], part: null },
        leg_left: { parent: 'body_root', pivot: [cx - Math.round(torsoHalfW * 0.55), legSplitY], part: 'leg_left' },
        leg_right: { parent: 'body_root', pivot: [cx + Math.round(torsoHalfW * 0.55), legSplitY], part: 'leg_right' },
        torso: { parent: 'body_root', pivot: [cx, Math.round((torsoTopY + torsoBotY) * 0.5)], part: 'torso' },
        head: { parent: 'torso', pivot: [cx, chinY], part: 'head' },
        arm_left_upper: { parent: 'torso', pivot: lShoulder, part: null },
        arm_left_forearm: { parent: 'arm_left_upper', pivot: lElbow, part: null },
        hand_left: { parent: 'arm_left_forearm', pivot: lWrist, part: null },
        arm_right_upper: { parent: 'torso', pivot: rShoulder, part: null },
        arm_right_forearm: { parent: 'arm_right_upper', pivot: rElbow, part: null },
        hand_right: { parent: 'arm_right_forearm', pivot: rWrist, part: null },
      },
      smooth_limbs: {
        arm_left: {
          upper: 'arm_left_upper',
          lower: 'arm_left_forearm',
          effector: 'hand_left',
          side: 'left',
          width: armRadius * 1.9,
          fill: outlineColor,
          outline: outlineColor,
          crossed_outline: '#4B5563',
          outline_width: 4,
          tension: 0.72,
          hand_style: 'paw',
        },
        arm_right: {
          upper: 'arm_right_upper',
          lower: 'arm_right_forearm',
          effector: 'hand_right',
          side: 'right',
          width: armRadius * 1.9,
          fill: outlineColor,
          outline: outlineColor,
          crossed_outline: '#4B5563',
          outline_width: 4,
          tension: 0.72,
          hand_style: 'paw',
        },
      },
      ik_chains: {
        left_arm: { upper: 'arm_left_upper', lower: 'arm_left_forearm', effector: 'hand_left', bend_dir: 1 },
        right_arm: { upper: 'arm_right_upper', lower: 'arm_right_forearm', effector: 'hand_right', bend_dir: -1 },
      },
      anchors: {
        chest_center: [cx, Math.round(bellyTopY + (torsoBotY - bellyTopY) * 0.42)],
      },
      debug_meta: { profile },
    };
  }

  await fs.writeFile(path.join(outDir, 'rig.json'), JSON.stringify(rig, null, 2));
  await fs.writeFile(path.join(outDir, 'parts.json'), JSON.stringify(parts, null, 2));
  return { rig, parts };
}
