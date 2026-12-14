import { sampleTrack } from './easing.js';
import { evaluateFrame } from './evaluator.js';
import { matrixToSvgString } from './ik.js';
import { renderSmoothLimbSvg } from './limb_renderer.js';

function renderSpeechBubble({ x, y, tailX, tailY, text, fill = '#FFFFFF', stroke = '#111111', accent = '#EF4444', scale = 1 }) {
  if (scale <= 0.05) return '';
  const w = Math.max(150, text.length * 16 + 44);
  const h = 62;
  const rx = 20;
  return `  <g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${scale.toFixed(3)})">
    <polygon points="${(tailX - x).toFixed(1)},${(tailY - y).toFixed(1)} -18,22 18,22" fill="${fill}" stroke="${stroke}" stroke-width="4" stroke-linejoin="round" />
    <rect x="${(-w / 2).toFixed(1)}" y="${(-h / 2).toFixed(1)}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="4" />
    <polygon points="${(tailX - x).toFixed(1)},${(tailY - y).toFixed(1)} -15,18 15,18" fill="${fill}" />
    <text x="0" y="8" text-anchor="middle" font-family="DejaVu Sans, Arial Black, sans-serif" font-weight="900" font-size="24" fill="${accent}">${text}</text>
  </g>`;
}

function renderAngryVein(x, y, pulse = 1) {
  return `  <g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${pulse.toFixed(2)})" fill="none" stroke="#EF4444" stroke-width="4.5" stroke-linecap="round">
    <path d="M -12 -4 Q -4 -4 -4 -12" />
    <path d="M 12 -4 Q 4 -4 4 -12" />
    <path d="M -12 4 Q -4 4 -4 12" />
    <path d="M 12 4 Q 4 4 4 12" />
  </g>`;
}

function renderCharacterExpressions(charId, expr, headMatrix) {
  if (!expr) return '';
  const items = [];

  if (charId === 'input1') {
    // Minion goggles center ~ (195, 165) and (305, 165), mouth ~ (275, 282)
    if (expr.angry > 0) {
      items.push(`<path d="M 145 102 L 245 130" stroke="#101010" stroke-width="11" stroke-linecap="round" />`);
      items.push(`<path d="M 365 92 L 265 128" stroke="#101010" stroke-width="11" stroke-linecap="round" />`);
    }
    if (expr.talk > 0.15) {
      const mh = 8 + expr.talk * 18;
      items.push(`<ellipse cx="272" cy="285" rx="26" ry="${mh.toFixed(1)}" fill="#4A1010" stroke="#101010" stroke-width="4" />`);
      items.push(`<ellipse cx="272" cy="${(285 + mh * 0.4).toFixed(1)}" rx="14" ry="${(mh * 0.45).toFixed(1)}" fill="#F472B6" />`);
    }
    if (expr.bandaid) {
      items.push(`<g transform="translate(215 68) rotate(-14)">
        <rect x="-24" y="-10" width="48" height="20" rx="6" fill="#FDE68A" stroke="#78350F" stroke-width="3" />
        <line x1="-6" y1="-10" x2="-6" y2="10" stroke="#D97706" stroke-width="2" />
        <line x1="6" y1="-10" x2="6" y2="10" stroke="#D97706" stroke-width="2" />
      </g>`);
    }
  } else {
    // Panda eyes ~ (415, 290) and (575, 290), nose/mouth ~ (496, 358)
    if (expr.angry > 0) {
      items.push(`<path d="M 355 215 L 470 258" stroke="#101010" stroke-width="18" stroke-linecap="round" />`);
      items.push(`<path d="M 645 215 L 530 258" stroke="#101010" stroke-width="18" stroke-linecap="round" />`);
    }
    if (expr.talk > 0.15) {
      const mh = 14 + expr.talk * 28;
      items.push(`<ellipse cx="496" cy="395" rx="38" ry="${mh.toFixed(1)}" fill="#4A1010" stroke="#101010" stroke-width="6" />`);
      items.push(`<ellipse cx="496" cy="${(395 + mh * 0.4).toFixed(1)}" rx="22" ry="${(mh * 0.42).toFixed(1)}" fill="#F472B6" />`);
    }
    if (expr.bandaid) {
      items.push(`<g transform="translate(650 185) rotate(22)">
        <rect x="-38" y="-15" width="76" height="30" rx="9" fill="#FDE68A" stroke="#78350F" stroke-width="5" />
        <line x1="-10" y1="-15" x2="-10" y2="15" stroke="#D97706" stroke-width="3" />
        <line x1="10" y1="-15" x2="10" y2="15" stroke="#D97706" stroke-width="3" />
      </g>`);
    }
  }

  if (items.length === 0) return '';
  return `  <g transform="${matrixToSvgString(headMatrix)}">\n    ${items.join('\n    ')}\n  </g>`;
}

function renderFightCloud(t, fight) {
  if (!fight || t < fight.t_start || t > fight.t_end) return '';
  const u = (t - fight.t_start) / (fight.t_end - fight.t_start);
  const env = u < 0.12 ? u / 0.12 : u > 0.85 ? (1 - u) / 0.15 : 1;
  const cx = fight.x ?? 640;
  const cy = fight.y ?? 450;
  const rot = (t * 280) % 360;
  const pulse = (0.95 + 0.12 * Math.sin(t * 26)) * env;

  const words = ['POW!', 'BAM!', 'BONK!', 'CRASH!'];
  const wordIdx = Math.floor(t * 6) % words.length;
  const word = words[wordIdx];
  const wordX = cx + Math.sin(t * 17) * 95;
  const wordY = cy - 115 + Math.cos(t * 21) * 35;

  const puffs = [];
  for (let i = 0; i < 8; i++) {
    const ang = (i / 8) * Math.PI * 2 + t * 4.5;
    const dist = 65 + 22 * Math.sin(t * 15 + i * 1.7);
    const px = Math.cos(ang) * dist;
    const py = Math.sin(ang) * dist * 0.78;
    const r = 64 + 14 * Math.cos(t * 11 + i);
    puffs.push(`<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${r.toFixed(1)}" fill="#F8FAFC" stroke="#1E293B" stroke-width="5" />`);
  }

  // Alternating peeking cartoon limbs from the dust ball
  const pokeAng = Math.sin(t * 24) * 35;
  const pawX = Math.cos(t * 14) * 125;
  const pawY = Math.sin(t * 19) * 80;

  return `  <g transform="translate(${cx} ${cy}) scale(${pulse.toFixed(3)})">
    <!-- Peeking limbs -->
    <g transform="translate(${pawX.toFixed(1)} ${pawY.toFixed(1)}) rotate(${pokeAng.toFixed(1)})">
      <rect x="-26" y="-14" width="52" height="28" rx="14" fill="#F7C927" stroke="#101010" stroke-width="5" />
    </g>
    <g transform="translate(${(-pawX * 0.9).toFixed(1)} ${(-pawY * 0.8).toFixed(1)}) rotate(${(-pokeAng).toFixed(1)})">
      <rect x="-28" y="-16" width="56" height="32" rx="16" fill="#101010" stroke="#444444" stroke-width="4" />
    </g>
    <!-- Main spinning dust puffs -->
    <g transform="rotate(${(rot * 0.25).toFixed(1)})">
      ${puffs.join('\n      ')}
      <circle cx="0" cy="0" r="88" fill="#FFFFFF" />
      <path d="M -45 -20 Q -15 -45 20 -25 M 15 35 Q 45 15 30 -15 M -40 30 Q -10 55 20 40" fill="none" stroke="#CBD5E1" stroke-width="6" stroke-linecap="round" />
    </g>
    <!-- Flying stars -->
    <g transform="translate(${(Math.cos(t * 9) * 145).toFixed(1)} ${(Math.sin(t * 9) * 95 - 30).toFixed(1)}) rotate(${rot.toFixed(1)})">
      <polygon points="0,-18 5,-5 18,-5 7,4 11,17 0,9 -11,17 -7,4 -18,-5 -5,-5" fill="#FACC15" stroke="#101010" stroke-width="3" />
    </g>
    <g transform="translate(${(Math.cos(t * 9 + 2.5) * 150).toFixed(1)} ${(Math.sin(t * 9 + 2.5) * 95 - 20).toFixed(1)}) rotate(${(-rot).toFixed(1)})">
      <polygon points="0,-15 4,-4 15,-4 6,3 9,14 0,7 -9,14 -6,3 -15,-4 -4,-4" fill="#FB923C" stroke="#101010" stroke-width="3" />
    </g>
  </g>
  <g transform="translate(${wordX.toFixed(1)} ${wordY.toFixed(1)}) rotate(${(Math.sin(t * 20) * 10).toFixed(1)}) scale(${env.toFixed(2)})">
    <polygon points="-58,-18 -20,-34 10,-22 48,-36 38,-6 64,12 28,22 14,38 -14,24 -48,32 -36,4 -64,-6" fill="#FEF08A" stroke="#DC2626" stroke-width="4" />
    <text x="0" y="9" text-anchor="middle" font-family="DejaVu Sans, Arial Black, sans-serif" font-weight="900" font-size="24" fill="#DC2626">${word}</text>
  </g>`;
}

/**
 * Compose a 1280x720 multi-character animated scene frame at time t.
 */
export function composeSceneFrameSvg(scene, actorsMap, t) {
  const w = scene.canvas?.width ?? 1280;
  const h = scene.canvas?.height ?? 720;
  const groundY = scene.groundY ?? 605;

  const cam = scene.camera ? sampleTrack(scene.camera, t, { dx: 0, dy: 0, zoom: 1 }) : { dx: 0, dy: 0, zoom: 1 };
  const fightActive = scene.fightCloud && t >= scene.fightCloud.t_start && t <= scene.fightCloud.t_end;
  const shakeX = fightActive ? Math.sin(t * 73) * 9 : 0;
  const shakeY = fightActive ? Math.cos(t * 61) * 7 : 0;

  // Stage background + speed lines during charge/fight
  const chargeActive = scene.chargeWindow && t >= scene.chargeWindow.t_start && t <= scene.chargeWindow.t_end;
  let speedLines = '';
  if (chargeActive || fightActive) {
    const lines = [];
    for (let i = 0; i < 14; i++) {
      const ly = 70 + i * 44;
      const offset = ((t * 900 + i * 130) % 240);
      lines.push(`<line x1="${offset}" y1="${ly}" x2="${offset + 220}" y2="${ly}" stroke="#FFFFFF" stroke-width="4" opacity="0.55" stroke-linecap="round" />`);
      lines.push(`<line x1="${w - offset}" y1="${ly + 16}" x2="${w - offset - 220}" y2="${ly + 16}" stroke="#FFFFFF" stroke-width="4" opacity="0.55" stroke-linecap="round" />`);
    }
    speedLines = `  <g>${lines.join('')}</g>\n`;
  }

  const actorLayers = [];
  const shadowLayers = [];
  const fxLayers = [];

  for (const actorSpec of scene.actors) {
    const actorData = actorsMap[actorSpec.id];
    if (!actorData) continue;
    const { rig, parts } = actorData;

    const stageSample = sampleTrack(actorSpec.stageTrack, t, {
      x: w * 0.5,
      y: groundY,
      sx: 0.5,
      sy: 0.5,
      flipX: 1,
      visible: 1,
      angry: 0,
      talk: 0,
      bandaid: 0,
      vein: 0,
    });

    // Contact shadow stays visible even during rush
    const shadowW = (actorSpec.shadowWidth ?? 110) * Math.abs(stageSample.sx);
    shadowLayers.push(
      `  <ellipse cx="${stageSample.x.toFixed(1)}" cy="${(groundY + 12).toFixed(1)}" rx="${(shadowW * 0.95).toFixed(1)}" ry="15" fill="rgba(15, 23, 42, 0.16)" />`
    );

    if (stageSample.visible < 0.5) continue;

    const evalState = evaluateFrame(rig, actorSpec.timeline, t);
    const rootPivot = rig.bones[rig.root]?.pivot ?? [rig.canvas.width * 0.5, rig.canvas.height - 40];

    const partToBone = {};
    for (const [bName, b] of Object.entries(rig.bones)) {
      if (b.part) partToBone[b.part] = bName;
    }

    const innerParts = [];
    for (const partId of evalState.zOrder) {
      if (rig.smooth_limbs?.[partId]) {
        const limbSvg = renderSmoothLimbSvg(rig, evalState, partId, `${actorSpec.id}_`);
        if (limbSvg) innerParts.push(limbSvg);
        continue;
      }
      let rawContent = parts[partId];
      if (!rawContent) continue;
      const boneName = partToBone[partId] || partId;
      const m = evalState.worldMatrices[boneName];
      const tAttr = m ? ` transform="${matrixToSvgString(m)}"` : '';
      const v = evalState.activeVariants?.[boneName];
      if (v && typeof rawContent === 'object') {
        rawContent = rawContent[v] ?? rawContent.default ?? Object.values(rawContent)[0];
      }
      innerParts.push(`      <g id="${actorSpec.id}_${partId}"${tAttr}>\n${rawContent}\n      </g>`);
    }

    const exprSvg = renderCharacterExpressions(
      rig.character_id,
      { angry: stageSample.angry, talk: stageSample.talk, bandaid: stageSample.bandaid > 0.5 },
      evalState.worldMatrices.head
    );

    const scaleX = stageSample.sx * (stageSample.flipX >= 0 ? 1 : -1);
    const scaleY = stageSample.sy;
    const actorTransform = `translate(${stageSample.x.toFixed(1)} ${stageSample.y.toFixed(1)}) scale(${scaleX.toFixed(4)} ${scaleY.toFixed(4)}) translate(${(-rootPivot[0]).toFixed(1)} ${(-rootPivot[1]).toFixed(1)})`;

    actorLayers.push(`  <g transform="${actorTransform}">\n${innerParts.join('\n')}\n${exprSvg}\n  </g>`);

    if (stageSample.vein > 0.5) {
      const vx = stageSample.x + (stageSample.flipX >= 0 ? 85 : -85);
      const vy = stageSample.y - 345;
      fxLayers.push(renderAngryVein(vx, vy, 0.9 + 0.15 * Math.sin(t * 20)));
    }
  }

  // Speech bubbles
  for (const b of scene.bubbles || []) {
    if (t >= b.t_start && t <= b.t_end) {
      const localU = Math.min(1, (t - b.t_start) / 0.12);
      const outU = Math.min(1, (b.t_end - t) / 0.1);
      const pop = Math.min(localU, outU);
      const bounceY = Math.sin(t * 24) * 3;
      fxLayers.push(renderSpeechBubble({ ...b, y: b.y + bounceY, scale: pop }));
    }
  }

  // Running dust puffs
  for (const puff of scene.dustPuffs || []) {
    if (t >= puff.t_start && t <= puff.t_end) {
      const u = (t - puff.t_start) / (puff.t_end - puff.t_start);
      const px = puff.x + puff.vx * u;
      const py = puff.y - u * 26;
      const r = puff.r * (0.6 + u * 0.8);
      const op = (1 - u) * 0.75;
      fxLayers.push(`  <circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${r.toFixed(1)}" fill="#F1F5F9" stroke="#94A3B8" stroke-width="2.5" opacity="${op.toFixed(2)}" />`);
    }
  }

  const fightSvg = renderFightCloud(t, scene.fightCloud);

  const camCenter = `translate(${(w / 2 + cam.dx + shakeX).toFixed(1)} ${(h / 2 + cam.dy + shakeY).toFixed(1)}) scale(${cam.zoom.toFixed(4)}) translate(${(-w / 2).toFixed(1)} ${(-h / 2).toFixed(1)})`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>
    <linearGradient id="skyGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${fightActive ? '#FEE2E2' : '#DBEAFE'}" />
      <stop offset="68%" stop-color="${fightActive ? '#FEF3C7' : '#FEF9C3'}" />
      <stop offset="100%" stop-color="#FEFCE8" />
    </linearGradient>
  </defs>
  <g transform="${camCenter}">
    <rect width="${w}" height="${h}" fill="url(#skyGrad)" />
    <!-- Soft cartoon hills -->
    <path d="M 0 ${groundY - 40} Q 280 ${groundY - 150} 620 ${groundY - 40} T 1280 ${groundY - 50} L 1280 ${groundY} L 0 ${groundY} Z" fill="#D9F99D" opacity="0.65" />
    <rect x="0" y="${groundY}" width="${w}" height="${h - groundY}" fill="#BEF264" />
    <line x1="0" y1="${groundY}" x2="${w}" y2="${groundY}" stroke="#4D7C0F" stroke-width="5" />
${speedLines}${shadowLayers.join('\n')}
${actorLayers.join('\n')}
${fightSvg}
${fxLayers.join('\n')}
  </g>
</svg>\n`;
}
