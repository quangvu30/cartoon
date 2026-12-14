import { buildSmoothLimbGeometry, transformPoint } from './ik.js';

/**
 * Render a smooth curved Bezier cartoon limb + oriented hand/paw from solved bone world matrices.
 */
export function renderSmoothLimbSvg(rig, evalState, limbId, idPrefix = '') {
  const limb = rig.smooth_limbs?.[limbId];
  if (!limb) return null;

  const upperBone = rig.bones[limb.upper];
  const lowerBone = rig.bones[limb.lower];
  const effBone = rig.bones[limb.effector];
  if (!upperBone || !lowerBone || !effBone) return null;

  const S = transformPoint(evalState.worldMatrices[limb.upper], upperBone.pivot);
  const E = transformPoint(evalState.worldMatrices[limb.lower], lowerBone.pivot);
  const W = transformPoint(evalState.worldMatrices[limb.effector], effBone.pivot);

  const { d, wristAngleDeg } = buildSmoothLimbGeometry(S, E, W, limb.tension ?? 0.78);
  const w = limb.width ?? 26;
  const ow = limb.outline_width ?? 5;
  const fill = limb.fill ?? '#F7C927';
  const variant = evalState.activeVariants?.[limbId] || 'default';
  const outline = variant === 'crossed' && limb.crossed_outline ? limb.crossed_outline : (limb.outline ?? '#101010');

  const handRotOffset = evalState.boneLocalPoses?.[limb.effector]?.rot ?? 0;
  const handAngle = wristAngleDeg + handRotOffset;
  const sideFlip = limb.side === 'right' ? -1 : 1;

  let handSvg = '';
  if (limb.hand_style === 'mitten' && variant !== 'hidden') {
    const hs = limb.hand_scale ?? 1.0;
    // Cartoon mitten hand with thumb, scaled to arm width, seamless at wrist (0,0)
    const r = w * 0.54;
    const len = r * 1.45;
    const thumbScale = sideFlip;
    handSvg = `
    <g transform="translate(${W[0].toFixed(1)} ${W[1].toFixed(1)}) rotate(${handAngle.toFixed(1)}) scale(${hs.toFixed(2)} ${(hs * thumbScale).toFixed(2)})">
      <path d="M -2 ${(-r * 0.85).toFixed(1)}
               C ${(len * 0.6).toFixed(1)} ${(-r * 1.05).toFixed(1)}, ${(len * 1.15).toFixed(1)} ${(-r * 0.5).toFixed(1)}, ${(len * 1.05).toFixed(1)} ${(r * 0.25).toFixed(1)}
               C ${(len * 0.9).toFixed(1)} ${(r * 0.95).toFixed(1)}, ${(len * 0.3).toFixed(1)} ${(r * 1.15).toFixed(1)}, ${(len * 0.15).toFixed(1)} ${(r * 0.82).toFixed(1)}
               C ${(len * 0.35).toFixed(1)} ${(r * 1.38).toFixed(1)}, ${(-r * 0.1).toFixed(1)} ${(r * 1.35).toFixed(1)}, ${(-r * 0.3).toFixed(1)} ${(r * 0.78).toFixed(1)}
               L -2 ${(r * 0.78).toFixed(1)} Z"
            fill="${fill}" stroke="${outline}" stroke-width="${ow}" stroke-linejoin="round" stroke-linecap="round" />
      <circle cx="0" cy="0" r="${(w * 0.48).toFixed(1)}" fill="${fill}" />
    </g>`;
  } else if (limb.hand_style === 'paw' && variant !== 'hidden') {
    // Soft rounded panda paw tip extending cleanly from wrist
    const r = w * 0.48;
    handSvg = `
    <g transform="translate(${W[0].toFixed(1)} ${W[1].toFixed(1)}) rotate(${handAngle.toFixed(1)})">
      <ellipse cx="${(r * 0.45).toFixed(1)}" cy="0" rx="${(r * 1.15).toFixed(1)}" ry="${(r * 0.96).toFixed(1)}" fill="${fill}" stroke="${outline}" stroke-width="${ow}" />
      <circle cx="0" cy="0" r="${(r * 0.92).toFixed(1)}" fill="${fill}" />
    </g>`;
  }

  return `  <g id="${idPrefix}${limbId}">
    <path d="${d}" fill="none" stroke="${outline}" stroke-width="${w + ow * 2}" stroke-linecap="round" stroke-linejoin="round" />
    <path d="${d}" fill="none" stroke="${fill}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" />${handSvg}
  </g>`;
}
