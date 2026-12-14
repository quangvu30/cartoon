import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { composeSceneFrameSvg } from '../core/scene_composer.js';
import { renderContactSheet, renderSvgFrames } from '../render/gpu_renderer.js';
import { exportMp4 } from '../render/video_exporter.js';

/**
 * Art Director + Motion Programmer Production:
 * Two characters ("input1" Minion vs "input2" Panda) argue heatedly,
 * escalate face-to-face, charge at each other, fight in a cartoon dust cloud,
 * then bounce apart dizzy and glaring.
 * Duration: 8.0s @ 30fps = 240 frames (1280x720 HD), GPU-rendered.
 */
async function loadRig(dir) {
  const rig = JSON.parse(await fs.readFile(path.join(dir, 'rig.json'), 'utf8'));
  const parts = JSON.parse(await fs.readFile(path.join(dir, 'parts.json'), 'utf8'));
  return { rig, parts };
}

function buildInput1Timeline(rig) {
  const rRest = rig.bones.hand_right.pivot;
  const lRest = rig.bones.hand_left.pivot;
  const baseOrder = [...rig.default_z_order];
  const pointOrder = baseOrder.filter((id) => id !== 'arm_right');
  pointOrder.push('arm_right');

  const crossOrder = baseOrder.filter((id) => !['arm_right', 'arm_left'].includes(id));
  const tIdx = crossOrder.indexOf('torso');
  crossOrder.splice(tIdx + 1, 0, 'arm_right', 'arm_left');

  return {
    version: '1.0',
    character_id: 'input1',
    action: 'argue_and_fight',
    fps: 30,
    duration: 8.0,
    tracks: {
      torso: [
        { t: 0.0, dy: 0, rot: 0, sx: 1, sy: 1, ease: 'easeInOut' },
        { t: 0.4, dy: -8, rot: 6, sx: 0.98, sy: 1.03, ease: 'easeOut' },
        { t: 0.8, dy: 4, rot: 8, sx: 1.02, sy: 0.98, ease: 'easeInOut' },
        { t: 1.2, dy: -6, rot: 5, sx: 0.99, sy: 1.02, ease: 'easeInOut' },
        { t: 1.8, dy: 0, rot: -3, sx: 1, sy: 1, ease: 'easeInOut' },
        { t: 2.5, dy: 4, rot: -5, sx: 1.02, sy: 0.97, ease: 'easeOut' },
        { t: 3.4, dy: -4, rot: 4, sx: 0.98, sy: 1.02, ease: 'easeInOut' },
        { t: 4.1, dy: -8, rot: 10, sx: 0.97, sy: 1.04, ease: 'easeOut' },
        { t: 4.6, dy: 14, rot: -12, sx: 1.08, sy: 0.9, ease: 'easeInOut' },
        { t: 5.1, dy: -6, rot: 18, sx: 1.12, sy: 0.92, ease: 'easeOut' },
        { t: 6.9, dy: 12, rot: -16, sx: 1.06, sy: 0.94, ease: 'easeOut' },
        { t: 7.4, dy: -4, rot: 4, sx: 0.98, sy: 1.02, ease: 'easeOutBack' },
        { t: 8.0, dy: 0, rot: 0, sx: 1, sy: 1, ease: 'easeInOut' },
      ],
      head: [
        { t: 0.0, rot: 0, ease: 'easeInOut' },
        { t: 0.5, rot: 5, ease: 'easeOut' },
        { t: 1.0, rot: -4, ease: 'easeInOut' },
        { t: 1.5, rot: 6, ease: 'easeInOut' },
        { t: 2.4, rot: -6, ease: 'easeOut' },
        { t: 3.6, rot: 5, ease: 'easeInOut' },
        { t: 4.2, rot: 8, ease: 'easeOut' },
        { t: 4.8, rot: -10, ease: 'easeInOut' },
        { t: 7.1, rot: -14, ease: 'easeOut' },
        { t: 7.6, rot: 6, ease: 'easeOutBack' },
        { t: 8.0, rot: 2, ease: 'easeInOut' },
      ],
      leg_left: [
        { t: 0.0, dy: 0, rot: 0 },
        { t: 4.8, dy: 0, rot: 0 },
        { t: 5.15, dy: -16, rot: 25, ease: 'easeOut' },
        { t: 5.35, dy: 0, rot: -15 },
        { t: 6.9, dy: -10, rot: 12 },
        { t: 7.5, dy: 0, rot: 0, ease: 'easeOut' },
      ],
      leg_right: [
        { t: 0.0, dy: 0, rot: 0 },
        { t: 4.8, dy: 0, rot: 0 },
        { t: 5.15, dy: -6, rot: -25, ease: 'easeOut' },
        { t: 5.35, dy: 0, rot: 15 },
        { t: 6.9, dy: -6, rot: -12 },
        { t: 7.5, dy: 0, rot: 0, ease: 'easeOut' },
      ],
    },
    ik_tracks: {
      // Smooth curved pointing & real X-crossed arms (with shoulder protraction!)
      right_arm: [
        { t: 0.0, target: rRest, shoulder_shift: [0, 0], hand_rot: 0, bend_dir: 1, ease: 'easeInOut' },
        { t: 0.35, target: [545, 255], shoulder_shift: [6, -6], hand_rot: -4, bend_dir: 1, ease: 'easeOutBack' },
        { t: 0.75, target: [530, 228], shoulder_shift: [6, -6], hand_rot: -8, bend_dir: 1, ease: 'easeInOut' },
        { t: 1.15, target: [548, 258], shoulder_shift: [6, -6], hand_rot: 0, bend_dir: 1, ease: 'easeInOut' },
        { t: 1.65, target: [525, 238], shoulder_shift: [4, -4], hand_rot: -6, bend_dir: 1, ease: 'easeInOut' },
        // Crosses arms annoyed while Panda yells (2.1..3.5)
        { t: 2.35, target: [195, 345], shoulder_shift: [-44, 10], hand_rot: 8, bend_dir: -1, ease: 'easeInOutCubic' },
        { t: 3.4, target: [195, 345], shoulder_shift: [-44, 10], hand_rot: 8, bend_dir: -1, ease: 'easeInOut' },
        // Shouts back and winds up punch!
        { t: 3.9, target: [545, 245], shoulder_shift: [6, -4], hand_rot: -5, bend_dir: 1, ease: 'easeOutBack' },
        { t: 4.5, target: [175, 285], shoulder_shift: [0, 0], hand_rot: 10, bend_dir: -1, ease: 'easeInOut' },
        { t: 5.15, target: [555, 275], shoulder_shift: [12, 0], hand_rot: 0, bend_dir: 1, ease: 'easeOut' },
        // After fight: dangles then crosses arms glaring
        { t: 7.0, target: rRest, shoulder_shift: [0, 0], hand_rot: 0, bend_dir: -1, ease: 'easeOut' },
        { t: 7.6, target: [195, 345], shoulder_shift: [-44, 10], hand_rot: 8, bend_dir: -1, ease: 'easeOutBack' },
        { t: 8.0, target: [195, 345], shoulder_shift: [-44, 10], hand_rot: 8, bend_dir: -1, ease: 'easeInOut' },
      ],
      left_arm: [
        { t: 0.0, target: lRest, shoulder_shift: [0, 0], hand_rot: 0, bend_dir: 1, ease: 'easeInOut' },
        { t: 0.5, target: [52, 345], shoulder_shift: [0, 0], hand_rot: 6, bend_dir: 1, ease: 'easeOut' },
        { t: 1.8, target: [58, 365], shoulder_shift: [0, 0], hand_rot: 0, bend_dir: 1, ease: 'easeInOut' },
        { t: 2.45, target: [305, 336], shoulder_shift: [44, 10], hand_rot: -8, bend_dir: 1, ease: 'easeInOutCubic' },
        { t: 3.4, target: [305, 336], shoulder_shift: [44, 10], hand_rot: -8, bend_dir: 1, ease: 'easeInOut' },
        { t: 4.0, target: [42, 300], shoulder_shift: [0, 0], hand_rot: 8, bend_dir: 1, ease: 'easeOut' },
        { t: 4.7, target: [60, 235], shoulder_shift: [0, -6], hand_rot: 10, bend_dir: 1, ease: 'easeInOut' },
        { t: 5.15, target: [410, 275], shoulder_shift: [18, 0], hand_rot: 0, bend_dir: 1, ease: 'easeOut' },
        { t: 7.0, target: lRest, shoulder_shift: [0, 0], hand_rot: 0, bend_dir: 1, ease: 'easeOut' },
        { t: 7.7, target: [305, 336], shoulder_shift: [44, 10], hand_rot: -8, bend_dir: 1, ease: 'easeOutBack' },
        { t: 8.0, target: [305, 336], shoulder_shift: [44, 10], hand_rot: -8, bend_dir: 1, ease: 'easeInOut' },
      ],
    },
    z_order_events: [
      { t: 0.0, order: pointOrder },
      { t: 2.1, order: crossOrder },
      { t: 3.6, order: pointOrder },
      { t: 7.2, order: crossOrder },
    ],
    part_swap_events: [
      { t: 0.0, bone: 'arm_left', variant: 'default' },
      { t: 0.0, bone: 'arm_right', variant: 'default' },
      { t: 2.15, bone: 'arm_left', variant: 'crossed' },
      { t: 2.15, bone: 'arm_right', variant: 'crossed' },
      { t: 3.6, bone: 'arm_left', variant: 'default' },
      { t: 3.6, bone: 'arm_right', variant: 'default' },
      { t: 7.25, bone: 'arm_left', variant: 'crossed' },
      { t: 7.25, bone: 'arm_right', variant: 'crossed' },
    ],
  };
}

function buildInput2Timeline(rig) {
  const lRest = rig.bones.hand_left.pivot;
  const rRest = rig.bones.hand_right.pivot;
  const baseOrder = [...rig.default_z_order];

  const crossOrder = baseOrder.filter((id) => !['arm_right', 'arm_left'].includes(id));
  const tIdx = crossOrder.indexOf('torso');
  crossOrder.splice(tIdx + 1, 0, 'arm_right', 'arm_left');

  return {
    version: '1.0',
    character_id: 'input2',
    action: 'argue_and_fight',
    fps: 30,
    duration: 8.0,
    tracks: {
      torso: [
        { t: 0.0, dy: 0, rot: 0, sx: 1, sy: 1, ease: 'easeInOut' },
        { t: 0.8, dy: 4, rot: 3, sx: 1.02, sy: 0.98, ease: 'easeInOut' },
        { t: 1.6, dy: 0, rot: 4, sx: 1, sy: 1, ease: 'easeInOut' },
        // Panda argues heatedly (1.9..3.6)
        { t: 2.1, dy: -16, rot: -7, sx: 0.96, sy: 1.05, ease: 'easeOutBack' },
        { t: 2.6, dy: 8, rot: -4, sx: 1.04, sy: 0.96, ease: 'easeInOut' },
        { t: 3.1, dy: -14, rot: -8, sx: 0.96, sy: 1.05, ease: 'easeInOut' },
        { t: 3.7, dy: 0, rot: -3, sx: 1, sy: 1, ease: 'easeInOut' },
        // Escalation + windup
        { t: 4.3, dy: -10, rot: -9, sx: 0.97, sy: 1.03, ease: 'easeOut' },
        { t: 4.7, dy: 20, rot: 14, sx: 1.1, sy: 0.88, ease: 'easeInOut' },
        { t: 5.15, dy: -8, rot: -16, sx: 1.12, sy: 0.92, ease: 'easeOut' },
        // Post-fight bounce back & glare
        { t: 6.9, dy: 14, rot: 15, sx: 1.05, sy: 0.94, ease: 'easeOut' },
        { t: 7.45, dy: -4, rot: -3, sx: 0.98, sy: 1.02, ease: 'easeOutBack' },
        { t: 8.0, dy: 0, rot: 0, sx: 1, sy: 1, ease: 'easeInOut' },
      ],
      head: [
        { t: 0.0, rot: 0 },
        { t: 0.7, rot: 6, ease: 'easeInOut' },
        { t: 1.5, rot: -5, ease: 'easeInOut' },
        { t: 2.2, rot: -8, ease: 'easeOutBack' },
        { t: 2.9, rot: 7, ease: 'easeInOut' },
        { t: 3.5, rot: -9, ease: 'easeInOut' },
        { t: 4.3, rot: -10, ease: 'easeOut' },
        { t: 4.8, rot: 8, ease: 'easeInOut' },
        { t: 7.1, rot: 14, ease: 'easeOut' },
        { t: 7.7, rot: -4, ease: 'easeOutBack' },
        { t: 8.0, rot: -2, ease: 'easeInOut' },
      ],
      leg_left: [
        { t: 0.0, dy: 0, rot: 0 },
        { t: 4.8, dy: 0, rot: 0 },
        { t: 5.15, dy: -14, rot: -20, ease: 'easeOut' },
        { t: 5.35, dy: 0, rot: 12 },
        { t: 6.9, dy: -10, rot: -12 },
        { t: 7.5, dy: 0, rot: 0, ease: 'easeOut' },
      ],
      leg_right: [
        { t: 0.0, dy: 0, rot: 0 },
        { t: 4.8, dy: 0, rot: 0 },
        { t: 5.15, dy: -6, rot: 22, ease: 'easeOut' },
        { t: 5.35, dy: 0, rot: -12 },
        { t: 6.9, dy: -6, rot: 10 },
        { t: 7.5, dy: 0, rot: 0, ease: 'easeOut' },
      ],
    },
    ik_tracks: {
      // Panda faces left toward Minion; smooth natural elbow bends!
      left_arm: [
        { t: 0.0, target: lRest, shoulder_shift: [0, 0], bend_dir: 1, ease: 'easeInOut' },
        { t: 1.0, target: [265, 725], shoulder_shift: [0, 0], bend_dir: 1, ease: 'easeInOut' },
        { t: 1.8, target: [240, 680], shoulder_shift: [0, 0], bend_dir: 1, ease: 'easeOut' },
        // Shouting & waving both arms organically
        { t: 2.2, target: [135, 515], shoulder_shift: [-12, -10], bend_dir: -1, ease: 'easeOutBack' },
        { t: 2.6, target: [175, 580], shoulder_shift: [-10, -6], bend_dir: -1, ease: 'easeInOut' },
        { t: 3.0, target: [125, 495], shoulder_shift: [-12, -10], bend_dir: -1, ease: 'easeInOut' },
        { t: 3.5, target: [165, 560], shoulder_shift: [-10, -6], bend_dir: -1, ease: 'easeInOut' },
        // Wind-up & charge punch!
        { t: 4.3, target: [120, 540], shoulder_shift: [-15, 0], bend_dir: -1, ease: 'easeOut' },
        { t: 4.75, target: [760, 560], shoulder_shift: [0, 0], bend_dir: -1, ease: 'easeInOut' },
        { t: 5.18, target: [105, 585], shoulder_shift: [-18, 0], bend_dir: -1, ease: 'easeOut' },
        // Post-fight cross arms glare (smooth X-cross across white belly)
        { t: 7.0, target: lRest, shoulder_shift: [0, 0], bend_dir: 1, ease: 'easeOut' },
        { t: 7.65, target: [575, 710], shoulder_shift: [45, 18], bend_dir: 1, ease: 'easeOutBack' },
        { t: 8.0, target: [575, 710], shoulder_shift: [45, 18], bend_dir: 1, ease: 'easeInOut' },
      ],
      right_arm: [
        { t: 0.0, target: rRest, shoulder_shift: [0, 0], bend_dir: -1, ease: 'easeInOut' },
        { t: 1.0, target: [715, 715], shoulder_shift: [0, 0], bend_dir: -1, ease: 'easeInOut' },
        { t: 2.25, target: [835, 505], shoulder_shift: [12, -10], bend_dir: 1, ease: 'easeOutBack' },
        { t: 2.75, target: [785, 575], shoulder_shift: [10, -6], bend_dir: 1, ease: 'easeInOut' },
        { t: 3.25, target: [845, 495], shoulder_shift: [12, -10], bend_dir: 1, ease: 'easeInOut' },
        { t: 4.3, target: [815, 550], shoulder_shift: [12, 0], bend_dir: 1, ease: 'easeOut' },
        { t: 4.75, target: [795, 650], shoulder_shift: [0, 0], bend_dir: -1, ease: 'easeInOut' },
        { t: 5.18, target: [230, 615], shoulder_shift: [-20, 0], bend_dir: -1, ease: 'easeOut' },
        { t: 7.0, target: rRest, shoulder_shift: [0, 0], bend_dir: -1, ease: 'easeOut' },
        { t: 7.55, target: [405, 725], shoulder_shift: [-45, 18], bend_dir: -1, ease: 'easeOutBack' },
        { t: 8.0, target: [405, 725], shoulder_shift: [-45, 18], bend_dir: -1, ease: 'easeInOut' },
      ],
    },
    z_order_events: [
      { t: 0.0, order: baseOrder },
      { t: 7.2, order: crossOrder },
    ],
    part_swap_events: [
      { t: 0.0, bone: 'arm_left', variant: 'default' },
      { t: 0.0, bone: 'arm_right', variant: 'default' },
      { t: 7.25, bone: 'arm_left', variant: 'crossed' },
      { t: 7.25, bone: 'arm_right', variant: 'crossed' },
    ],
  };
}

async function main() {
  const { rig: rig1, parts: parts1 } = await loadRig('rigs/input1');
  const { rig: rig2, parts: parts2 } = await loadRig('rigs/input2');

  const actorsMap = {
    minion: { rig: rig1, parts: parts1 },
    panda: { rig: rig2, parts: parts2 },
  };

  const scene = {
    canvas: { width: 1280, height: 720 },
    groundY: 605,
    chargeWindow: { t_start: 4.85, t_end: 5.4 },
    fightCloud: { t_start: 5.32, t_end: 6.82, x: 640, y: 445 },
    camera: [
      { t: 0.0, dx: 0, dy: 0, zoom: 1.0, ease: 'easeInOut' },
      { t: 3.8, dx: 0, dy: -8, zoom: 1.04, ease: 'easeInOut' },
      { t: 5.0, dx: 0, dy: -16, zoom: 1.09, ease: 'easeInOut' },
      { t: 6.9, dx: 0, dy: -8, zoom: 1.04, ease: 'easeOut' },
      { t: 8.0, dx: 0, dy: 0, zoom: 1.0, ease: 'easeOut' },
    ],
    actors: [
      {
        id: 'minion',
        shadowWidth: 115,
        timeline: buildInput1Timeline(rig1),
        stageTrack: [
          { t: 0.0, x: 260, y: 605, sx: 0.62, sy: 0.62, flipX: 1, visible: 1, angry: 0, talk: 0, vein: 0, bandaid: 0 },
          { t: 0.3, x: 350, y: 605, sx: 0.62, sy: 0.62, flipX: 1, visible: 1, angry: 1, talk: 0.9, vein: 1, bandaid: 0, ease: 'easeOutBack' },
          { t: 0.85, x: 365, y: 605, sx: 0.62, sy: 0.62, flipX: 1, visible: 1, angry: 1, talk: 0.25, vein: 1, bandaid: 0, ease: 'easeInOut' },
          { t: 1.35, x: 375, y: 605, sx: 0.62, sy: 0.62, flipX: 1, visible: 1, angry: 1, talk: 0.95, vein: 1, bandaid: 0, ease: 'easeInOut' },
          { t: 1.8, x: 365, y: 605, sx: 0.62, sy: 0.62, flipX: 1, visible: 1, angry: 1, talk: 0.0, vein: 0, bandaid: 0, ease: 'easeInOut' },
          { t: 3.6, x: 360, y: 605, sx: 0.62, sy: 0.62, flipX: 1, visible: 1, angry: 1, talk: 0.0, vein: 1, bandaid: 0, ease: 'easeInOut' },
          { t: 4.1, x: 430, y: 605, sx: 0.62, sy: 0.62, flipX: 1, visible: 1, angry: 1, talk: 1.0, vein: 1, bandaid: 0, ease: 'easeOut' },
          { t: 4.75, x: 390, y: 605, sx: 0.65, sy: 0.58, flipX: 1, visible: 1, angry: 1, talk: 0.6, vein: 1, bandaid: 0, ease: 'easeInOut' },
          { t: 5.32, x: 615, y: 590, sx: 0.66, sy: 0.58, flipX: 1, visible: 1, angry: 1, talk: 0.9, vein: 1, bandaid: 0, ease: 'easeInCubic' },
          { t: 5.35, x: 615, y: 590, sx: 0.62, sy: 0.62, flipX: 1, visible: 0, angry: 1, talk: 0, vein: 0, bandaid: 1 },
          { t: 6.72, x: 600, y: 590, sx: 0.62, sy: 0.62, flipX: 1, visible: 0, angry: 1, talk: 0, vein: 0, bandaid: 1 },
          { t: 6.78, x: 580, y: 595, sx: 0.62, sy: 0.62, flipX: 1, visible: 1, angry: 1, talk: 0, vein: 0, bandaid: 1 },
          { t: 7.3, x: 365, y: 605, sx: 0.62, sy: 0.62, flipX: 1, visible: 1, angry: 1, talk: 0, vein: 1, bandaid: 1, ease: 'easeOutBack' },
          { t: 8.0, x: 365, y: 605, sx: 0.62, sy: 0.62, flipX: 1, visible: 1, angry: 1, talk: 0, vein: 1, bandaid: 1 },
        ],
      },
      {
        id: 'panda',
        shadowWidth: 120,
        timeline: buildInput2Timeline(rig2),
        stageTrack: [
          { t: 0.0, x: 960, y: 605, sx: 0.42, sy: 0.42, flipX: 1, visible: 1, angry: 0, talk: 0, vein: 0, bandaid: 0 },
          { t: 1.75, x: 930, y: 605, sx: 0.42, sy: 0.42, flipX: 1, visible: 1, angry: 1, talk: 0, vein: 0, bandaid: 0, ease: 'easeInOut' },
          { t: 2.25, x: 865, y: 605, sx: 0.42, sy: 0.42, flipX: 1, visible: 1, angry: 1, talk: 1.0, vein: 1, bandaid: 0, ease: 'easeOutBack' },
          { t: 2.85, x: 860, y: 605, sx: 0.42, sy: 0.42, flipX: 1, visible: 1, angry: 1, talk: 0.3, vein: 1, bandaid: 0, ease: 'easeInOut' },
          { t: 3.35, x: 845, y: 605, sx: 0.42, sy: 0.42, flipX: 1, visible: 1, angry: 1, talk: 1.0, vein: 1, bandaid: 0, ease: 'easeInOut' },
          { t: 3.9, x: 850, y: 605, sx: 0.42, sy: 0.42, flipX: 1, visible: 1, angry: 1, talk: 0.2, vein: 1, bandaid: 0, ease: 'easeInOut' },
          { t: 4.35, x: 815, y: 605, sx: 0.42, sy: 0.42, flipX: 1, visible: 1, angry: 1, talk: 0.9, vein: 1, bandaid: 0, ease: 'easeOut' },
          { t: 4.78, x: 875, y: 605, sx: 0.45, sy: 0.39, flipX: 1, visible: 1, angry: 1, talk: 0.5, vein: 1, bandaid: 0, ease: 'easeInOut' },
          { t: 5.32, x: 665, y: 590, sx: 0.45, sy: 0.39, flipX: 1, visible: 1, angry: 1, talk: 0.9, vein: 1, bandaid: 0, ease: 'easeInCubic' },
          { t: 5.35, x: 665, y: 590, sx: 0.42, sy: 0.42, flipX: 1, visible: 0, angry: 1, talk: 0, vein: 0, bandaid: 1 },
          { t: 6.72, x: 680, y: 590, sx: 0.42, sy: 0.42, flipX: 1, visible: 0, angry: 1, talk: 0, vein: 0, bandaid: 1 },
          { t: 6.78, x: 700, y: 595, sx: 0.42, sy: 0.42, flipX: 1, visible: 1, angry: 1, talk: 0, vein: 0, bandaid: 1 },
          { t: 7.35, x: 915, y: 605, sx: 0.42, sy: 0.42, flipX: 1, visible: 1, angry: 1, talk: 0, vein: 1, bandaid: 1, ease: 'easeOutBack' },
          { t: 8.0, x: 915, y: 605, sx: 0.42, sy: 0.42, flipX: 1, visible: 1, angry: 1, talk: 0, vein: 1, bandaid: 1 },
        ],
      },
    ],
    bubbles: [
      { t_start: 0.25, t_end: 1.75, x: 350, y: 150, tailX: 375, tailY: 225, text: 'HEY!! #$@!', accent: '#DC2626' },
      { t_start: 2.0,  t_end: 3.65, x: 865, y: 145, tailX: 845, tailY: 225, text: 'NO WAY! @#%', accent: '#2563EB' },
      { t_start: 3.85, t_end: 4.75, x: 430, y: 155, tailX: 440, tailY: 225, text: 'GRRRR!!', accent: '#DC2626' },
      { t_start: 4.05, t_end: 4.85, x: 825, y: 155, tailX: 815, tailY: 225, text: 'BRING IT!!', accent: '#2563EB' },
      { t_start: 7.15, t_end: 7.95, x: 365, y: 155, tailX: 365, tailY: 225, text: 'HMPH!!', accent: '#DC2626' },
      { t_start: 7.2,  t_end: 7.95, x: 915, y: 155, tailX: 915, tailY: 225, text: 'HUMPH!!', accent: '#2563EB' },
    ],
    dustPuffs: [
      { t_start: 4.85, t_end: 5.35, x: 340, y: 595, vx: -90, r: 22 },
      { t_start: 4.95, t_end: 5.45, x: 410, y: 595, vx: -110, r: 28 },
      { t_start: 4.85, t_end: 5.35, x: 920, y: 595, vx: 90, r: 22 },
      { t_start: 4.95, t_end: 5.45, x: 850, y: 595, vx: 110, r: 28 },
      { t_start: 6.82, t_end: 7.4,  x: 520, y: 595, vx: 60, r: 26 },
      { t_start: 6.82, t_end: 7.4,  x: 760, y: 595, vx: -60, r: 26 },
    ],
  };

  const outDir = 'output/argue_and_fight';
  const framesDir = path.join(outDir, 'frames');
  await fs.mkdir(framesDir, { recursive: true });
  await fs.writeFile(path.join(outDir, 'scene_spec.json'), JSON.stringify(scene, null, 2));

  const fps = 30;
  const duration = 8.0;
  const totalFrames = Math.round(fps * duration);
  const svgs = [];
  for (let i = 0; i < totalFrames; i++) {
    const t = (i / (totalFrames - 1)) * duration;
    svgs.push(composeSceneFrameSvg(scene, actorsMap, t));
  }

  const { backendUsed, framePaths } = await renderSvgFrames({
    svgs,
    outDir: framesDir,
    width: scene.canvas.width,
    height: scene.canvas.height,
    backend: process.env.RENDER_BACKEND || 'gpu',
  });

  const mp4Path = path.join(outDir, 'output.mp4');
  const { codecUsed } = await exportMp4({ framesDir, fps, outPath: mp4Path });

  // Build an 8-panel storyboard contact sheet (start, argue1, argue2, clash_antic, charge, fight1, fight2, aftermath)
  const keyTimes = [0.6, 2.4, 4.2, 5.15, 5.7, 6.3, 7.0, 7.8];
  const keyIdx = keyTimes.map((kt) => Math.min(framePaths.length - 1, Math.round((kt / duration) * (framePaths.length - 1))));
  const stripPath = await renderContactSheet({
    framePaths: keyIdx.map((i) => framePaths[i]),
    outPath: path.join(outDir, 'contact_sheet.png'),
    sharp,
  });

  // Also save 2x4 grid preview for crisp reading
  const cols = 4;
  const rows = 2;
  const cellW = 640;
  const cellH = 360;
  const resized = await Promise.all(
    keyIdx.map((idx) => sharp(framePaths[idx]).resize(cellW, cellH).toBuffer())
  );
  await sharp({
    create: { width: cellW * cols, height: cellH * rows, channels: 4, background: { r: 20, g: 20, b: 25, alpha: 1 } },
  })
    .composite(
      resized.map((buf, i) => ({
        input: buf,
        left: (i % cols) * cellW,
        top: Math.floor(i / cols) * cellH,
      }))
    )
    .png()
    .toFile(path.join(outDir, 'storyboard_grid.png'));

  console.log(JSON.stringify({
    scene: 'argue_and_fight',
    renderBackend: backendUsed,
    videoCodec: codecUsed,
    fps,
    duration,
    frames: framePaths.length,
    mp4: mp4Path,
    storyboardGrid: path.join(outDir, 'storyboard_grid.png'),
    contactSheet: stripPath,
  }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
