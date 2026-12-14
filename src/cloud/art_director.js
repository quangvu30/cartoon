import path from 'node:path';
import sharp from 'sharp';
import { callGeminiJson, callNanoBananaEdit, hasCloudKey } from './gemini_client.js';
import { planMotionOffline } from './motion_planner.js';
import { evaluateFrame } from '../core/evaluator.js';
import { composeFrameSvg } from '../core/svg_composer.js';
import { renderContactSheet, renderSvgFrames } from '../render/gpu_renderer.js';

/**
 * Orchestrates:
 *   1. (Optional) Nano Banana target pose reference image
 *   2. LLM Art Director (beat sheet + z-order plan)
 *   3. LLM Motion Programmer (Timeline IR JSON)
 *   4. VLM Visual Critic Loop (inspect 5-frame strip and refine if needed)
 * Falls back cleanly to rig-adaptive procedural Motion Planner when no API key is set.
 */
export async function generateTimeline({
  rig,
  rigParts,
  sourceImagePath,
  action,
  workDir,
  useCloud = hasCloudKey(),
}) {
  if (!useCloud || !hasCloudKey()) {
    const timeline = planMotionOffline(rig, action);
    return { mode: 'procedural-offline', timeline, refImagePath: null };
  }

  let refImagePath = null;
  if (sourceImagePath) {
    try {
      const candidateRef = path.join(workDir, 'target_pose_ref.png');
      await callNanoBananaEdit({
        prompt: `Keep the exact same flat vector cartoon character design, colors, outlines, and proportions as the input image, but pose the character performing: "${action}". Clean white background, full body visible.`,
        imagePaths: [sourceImagePath],
        outPath: candidateRef,
      });
      refImagePath = candidateRef;
    } catch (err) {
      console.warn(`[art_director] Nano Banana reference skipped: ${err.message}`);
    }
  }

  const images = [sourceImagePath, refImagePath].filter(Boolean);
  const compactRig = {
    character_id: rig.character_id,
    canvas: rig.canvas,
    default_z_order: rig.default_z_order,
    bones: rig.bones,
    ik_chains: rig.ik_chains,
  };

  // Step 1: Art Director
  const storyboard = await callGeminiJson({
    imagePaths: images,
    prompt: `You are a 2D Animation Art Director.
Given the character image(s) and rig schema below, plan a lively 1.5s-2.0s animation for action: "${action}".
Apply anticipation, follow-through, settle, and specify any layer z-order changes needed (e.g., arms crossing in front of torso and overlapping each other).

Rig Schema:
${JSON.stringify(compactRig, null, 2)}

Return JSON:
{
  "fps": 30,
  "duration": 1.8,
  "storyboard": [
    { "beat": "string", "t_start": 0.0, "t_end": 0.3, "note": "string" }
  ],
  "z_order_plan": [
    { "t": 0.0, "order": ["part_id..."] }
  ],
  "part_swap_plan": [
    { "t": 0.0, "bone": "hand_left", "variant": "default|tucked" }
  ]
}`,
  });

  // Step 2: Motion Programmer
  let timeline = await callGeminiJson({
    imagePaths: images,
    prompt: `You are a 2D Motion Programmer. Translate the Art Director storyboard into an exact Timeline IR JSON for our 2-bone IK + FK engine.

Canvas: ${rig.canvas.width}x${rig.canvas.height}
Rig Schema:
${JSON.stringify(compactRig, null, 2)}

Storyboard:
${JSON.stringify(storyboard, null, 2)}

Rules:
- Use "ik_tracks" for "left_arm" and "right_arm" with canvas target [x, y], "hand_rot" (deg), "lower_sx" (0.8-1.0 for foreshortening), "bend_dir" (-1 or 1).
- Use "tracks" for "torso" and "head" with dx, dy, rot, sx, sy.
- Keep wrist targets within natural arm reach (L1+L2) around shoulder pivots.
- Include "z_order_events" and "part_swap_events" matching the storyboard.
- Return ONLY valid Timeline IR JSON matching keys: version, character_id, action, fps, duration, storyboard, tracks, ik_tracks, z_order_events, part_swap_events.`,
  });

  // Step 3: VLM Critic Loop (1 refinement pass)
  try {
    const criticDir = path.join(workDir, '_critic');
    const sampleTimes = [0, 0.25, 0.5, 0.75, 1.0].map((u) => u * (timeline.duration || 1.8));
    const svgs = sampleTimes.map((t) => composeFrameSvg(rig, rigParts, evaluateFrame(rig, timeline, t)));
    const { framePaths } = await renderSvgFrames({
      svgs,
      outDir: criticDir,
      width: rig.canvas.width,
      height: rig.canvas.height,
      prefix: 'critic_',
    });
    const stripPath = await renderContactSheet({
      framePaths,
      outPath: path.join(criticDir, 'strip.png'),
      sharp,
    });

    const critique = await callGeminiJson({
      imagePaths: [stripPath],
      prompt: `Inspect these 5 chronological keyframe previews (0%, 25%, 50%, 75%, 100%) for action "${action}".
Check for detached limbs, wrong arm overlap z-order, or unnatural arm targets.
Return JSON: { "approved": true|false, "issues": ["..."], "refined_timeline": null | <full corrected timeline_ir JSON> }`,
    });

    if (critique && critique.approved === false && critique.refined_timeline?.ik_tracks) {
      timeline = critique.refined_timeline;
    }
  } catch (err) {
    console.warn(`[art_director] VLM critic skipped: ${err.message}`);
  }

  return { mode: 'cloud-gemini', timeline, refImagePath };
}
