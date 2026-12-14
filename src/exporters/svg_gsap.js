import { evaluateFrame } from '../core/evaluator.js';
import { matrixToSvgString } from '../core/ik.js';

/**
 * Export a self-contained animated HTML/SVG file driven by the exact Timeline IR.
 * Demonstrates format extensibility beyond PNG/MP4.
 */
export function exportAnimatedSvgHtml(rig, rigParts, timeline) {
  const width = rig.canvas?.width ?? 512;
  const height = rig.canvas?.height ?? 512;
  const viewBox = rig.canvas?.viewBox ?? `0 0 ${width} ${height}`;
  const fps = timeline.fps ?? 30;
  const duration = timeline.duration ?? 1.6;
  const totalFrames = Math.max(2, Math.round(duration * fps));

  const bakedFrames = [];
  for (let i = 0; i < totalFrames; i++) {
    const t = (i / (totalFrames - 1)) * duration;
    const state = evaluateFrame(rig, timeline, t);
    const matrices = {};
    for (const [boneName, m] of Object.entries(state.worldMatrices)) {
      matrices[boneName] = matrixToSvgString(m);
    }
    bakedFrames.push({
      t: Number(t.toFixed(4)),
      zOrder: state.zOrder,
      matrices,
      activeVariants: state.activeVariants,
    });
  }

  const partGroups = Object.entries(rigParts).map(([partId, content]) => {
    if (typeof content === 'object') {
      const subs = Object.entries(content)
        .map(([variant, markup]) => `      <g data-variant="${variant}">${markup}</g>`)
        .join('\n');
      return `    <g id="${partId}">\n${subs}\n    </g>`;
    }
    return `    <g id="${partId}">\n${content}\n    </g>`;
  }).join('\n');

  const partToBone = {};
  for (const [bName, b] of Object.entries(rig.bones)) {
    if (b.part) partToBone[b.part] = bName;
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${rig.character_id} - ${timeline.action}</title>
  <style>
    body { margin: 0; display: grid; place-items: center; min-height: 100vh; background: #18181b; font-family: sans-serif; color: #eee; }
    .card { background: #27272a; padding: 16px; border-radius: 12px; box-shadow: 0 12px 32px rgba(0,0,0,0.4); text-align: center; }
    svg { background: ${rig.canvas?.background ?? '#ffffff'}; border-radius: 8px; max-width: 90vw; height: auto; }
    .meta { margin-top: 8px; font-size: 13px; color: #a1a1aa; }
  </style>
</head>
<body>
  <div class="card">
    <svg id="stage" xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${viewBox}">
${partGroups}
    </svg>
    <div class="meta">${rig.character_id} — "${timeline.action}" (${fps} fps, ${duration}s)</div>
  </div>
  <script>
    const frames = ${JSON.stringify(bakedFrames)};
    const partToBone = ${JSON.stringify(partToBone)};
    const svg = document.getElementById('stage');
    const fps = ${fps};
    let idx = 0;
    function tick() {
      const f = frames[idx];
      for (const partId of f.zOrder) {
        const el = document.getElementById(partId);
        if (!el) continue;
        svg.appendChild(el);
        const bone = partToBone[partId] || partId;
        if (f.matrices[bone]) el.setAttribute('transform', f.matrices[bone]);
        const v = f.activeVariants[bone];
        if (v) {
          for (const child of el.querySelectorAll('[data-variant]')) {
            child.style.display = child.getAttribute('data-variant') === v ? 'inline' : 'none';
          }
        }
      }
      idx = (idx + 1) % frames.length;
      setTimeout(() => requestAnimationFrame(tick), 1000 / fps);
    }
    requestAnimationFrame(tick);
  </script>
</body>
</html>
`;
}
