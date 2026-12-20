import { matrixToSvgString } from './ik.js';
import { renderSmoothLimbSvg } from './limb_renderer.js';
import { renderSoftBodySvg } from './soft_body_renderer.js';
import { renderSkinnedPartSvg } from './skinned_renderer.js';

/**
 * Generic rig renderer (rig space): soft bodies, skinned vector parts, smooth limbs, rigid parts and an optional
 * `face` pseudo-part slot in the z-order (face items are wrapped in the head bone matrix).
 */
export function renderRigCharacter(rig, parts, evalState, { faceItems = [], idPrefix = '' } = {}) {
  const partToBone = {};
  for (const [bName, b] of Object.entries(rig.bones)) {
    if (b.part) partToBone[b.part] = bName;
  }
  const out = [];
  let faceDone = false;
  const faceSvg = () => {
    faceDone = true;
    if (!faceItems.length) return '';
    const m = evalState.worldMatrices.head;
    return `    <g id="${idPrefix}face"${m ? ` transform="${matrixToSvgString(m)}"` : ''}>\n      ${faceItems.join('\n      ')}\n    </g>`;
  };
  for (const partId of evalState.zOrder) {
    if (partId === 'face') {
      out.push(faceSvg());
      continue;
    }
    if (rig.soft_bodies?.[partId]) {
      out.push(renderSoftBodySvg(rig, evalState, partId, idPrefix));
      continue;
    }
    if (rig.skinned_parts?.[partId]) {
      out.push(renderSkinnedPartSvg(rig, evalState, partId, idPrefix));
      continue;
    }
    if (rig.smooth_limbs?.[partId]) {
      const limbSvg = renderSmoothLimbSvg(rig, evalState, partId, idPrefix);
      if (limbSvg) out.push(limbSvg);
      continue;
    }
    const raw = parts[partId];
    if (!raw) continue;
    const m = evalState.worldMatrices[partToBone[partId] || partId];
    out.push(`    <g id="${idPrefix}${partId}"${m ? ` transform="${matrixToSvgString(m)}"` : ''}>\n${raw}\n    </g>`);
  }
  if (!faceDone) out.push(faceSvg());
  return out.join('\n');
}
