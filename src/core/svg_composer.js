import { matrixToSvgString } from './ik.js';
import { renderSmoothLimbSvg } from './limb_renderer.js';

/**
 * Compose a standalone SVG string for a single evaluated frame.
 * Supports both rigid hierarchical part transforms and smooth Bezier limbs.
 */
export function composeFrameSvg(rig, rigParts, evalState, options = {}) {
  const width = rig.canvas?.width ?? 512;
  const height = rig.canvas?.height ?? 512;
  const viewBox = rig.canvas?.viewBox ?? `0 0 ${width} ${height}`;
  const background = options.background ?? rig.canvas?.background ?? '#FFFFFF';

  const partToBone = {};
  for (const [boneName, bone] of Object.entries(rig.bones)) {
    if (bone.part) partToBone[bone.part] = boneName;
  }

  const layers = [];
  for (const partId of evalState.zOrder) {
    if (rig.smooth_limbs?.[partId]) {
      const limbSvg = renderSmoothLimbSvg(rig, evalState, partId);
      if (limbSvg) layers.push(limbSvg);
      continue;
    }

    let rawContent = rigParts[partId];
    if (!rawContent) continue;

    const boneName = partToBone[partId] || partId;
    const matrix = evalState.worldMatrices[boneName];
    const transformAttr = matrix ? ` transform="${matrixToSvgString(matrix)}"` : '';

    const desiredVariant = evalState.activeVariants?.[boneName];
    if (desiredVariant && typeof rawContent === 'object') {
      rawContent = rawContent[desiredVariant] ?? rawContent.default ?? Object.values(rawContent)[0];
    }

    layers.push(`  <g id="${partId}"${transformAttr}>\n${rawContent}\n  </g>`);
  }

  const bgRect = background && background !== 'transparent'
    ? `  <rect width="${width}" height="${height}" fill="${background}" />\n`
    : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${viewBox}">\n${bgRect}${layers.join('\n')}\n</svg>\n`;
}
