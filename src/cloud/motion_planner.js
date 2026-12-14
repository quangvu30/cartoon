/**
 * Rig-adaptive procedural Art Director & Motion Planner.
 * Uses smooth Bezier limbs, shoulder protraction, natural elbow arcs, and dynamic z-order.
 */

function clampPointToCanvas(pt, rig, pad = 38) {
  const w = rig.canvas?.width ?? 512;
  const h = rig.canvas?.height ?? 512;
  return [
    Math.max(pad, Math.min(w - pad, pt[0])),
    Math.max(pad, Math.min(h - pad, pt[1])),
  ];
}

function chestTargetsFromRig(rig) {
  const torso = rig.bones.torso?.pivot ?? [rig.canvas.width * 0.5, rig.canvas.height * 0.65];
  const lShoulder = rig.bones.arm_left_upper?.pivot ?? [torso[0] - 80, torso[1] - 60];
  const rShoulder = rig.bones.arm_right_upper?.pivot ?? [torso[0] + 80, torso[1] - 60];
  const lElbow = rig.bones.arm_left_forearm?.pivot ?? [lShoulder[0] - 20, lShoulder[1] + 55];
  const rElbow = rig.bones.arm_right_forearm?.pivot ?? [rShoulder[0] + 20, rShoulder[1] + 55];
  const lHandRest = rig.bones.hand_left?.pivot ?? [lElbow[0] + 10, lElbow[1] + 55];
  const rHandRest = rig.bones.hand_right?.pivot ?? [rElbow[0] - 10, rElbow[1] + 55];

  const shoulderSpan = Math.abs(rShoulder[0] - lShoulder[0]) || 160;
  const armLen = Math.hypot(lElbow[0] - lShoulder[0], lElbow[1] - lShoulder[1]) +
    Math.hypot(lHandRest[0] - lElbow[0], lHandRest[1] - lElbow[1]);

  const chestAnchor = rig.anchors?.chest_center ?? [
    (lShoulder[0] + rShoulder[0]) * 0.5,
    (lShoulder[1] + rShoulder[1]) * 0.5 + armLen * 0.55,
  ];

  return {
    torso,
    lShoulder,
    rShoulder,
    lHandRest,
    rHandRest,
    shoulderSpan,
    armLen,
    centerX: chestAnchor[0],
    chestY: chestAnchor[1],
  };
}

export function normalizeActionKey(actionText) {
  const s = (actionText || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (s.includes('khoanh') || s.includes('cross')) return 'cross_arms';
  if (s.includes('vay') || s.includes('chao') || s.includes('wave')) return 'wave';
  if (s.includes('nhun') || s.includes('vui') || s.includes('bounce') || s.includes('happy') || s.includes('idle')) {
    return 'happy_bounce';
  }
  return 'cross_arms';
}

export function planMotionOffline(rig, actionText) {
  const kind = normalizeActionKey(actionText);
  const g = chestTargetsFromRig(rig);
  const baseOrder = [...(rig.default_z_order || [])];
  const hasSmooth = Boolean(rig.smooth_limbs);

  if (kind === 'cross_arms') {
    // Place right arm behind left arm, both cleanly in front of torso
    const crossOrder = baseOrder.filter((id) => !['arm_right', 'arm_left'].includes(id));
    const torsoIdx = Math.max(0, crossOrder.indexOf('torso'));
    crossOrder.splice(torsoIdx + 1, 0, 'arm_right', 'arm_left');

    // Protract shoulders slightly inward so wide cartoon torsos can genuinely X-cross arms!
    const shoulderPull = Math.round(g.shoulderSpan * 0.13);
    const crossReachX = Math.round(g.shoulderSpan * 0.18);
    const rightWristTarget = [g.centerX - crossReachX, g.chestY - g.armLen * 0.04];
    const leftWristTarget = [g.centerX + crossReachX, g.chestY - g.armLen * 0.06];

    const rAntic = clampPointToCanvas([g.rHandRest[0] + g.shoulderSpan * 0.07, g.rHandRest[1] - g.armLen * 0.14], rig);
    const lAntic = clampPointToCanvas([g.lHandRest[0] - g.shoulderSpan * 0.07, g.lHandRest[1] - g.armLen * 0.14], rig);

    return {
      version: '1.0',
      character_id: rig.character_id,
      action: actionText || 'khoanh tay trước ngực',
      fps: 30,
      duration: 1.8,
      storyboard: [
        { beat: 'hold_rest', t_start: 0.0, t_end: 0.15, note: 'Giữ nhẹ tư thế ban đầu' },
        { beat: 'anticipation', t_start: 0.15, t_end: 0.4, note: 'Nhún nhẹ thân, mở nhẹ hai khuỷu tay lấy đà' },
        { beat: 'reach_and_cross', t_start: 0.4, t_end: 1.15, note: 'Thu nhẹ vai, tay phải luồn vào trong, tay trái vắt chéo đè lên trên' },
        { beat: 'settle', t_start: 1.15, t_end: 1.8, note: 'Ép gọn hai tay trước ngực, gật nhẹ đầu tự tin' },
      ],
      tracks: {
        torso: [
          { t: 0.0, dy: 0, rot: 0, sx: 1, sy: 1, ease: 'easeInOut' },
          { t: 0.15, dy: 0, rot: 0, sx: 1, sy: 1, ease: 'easeInOut' },
          { t: 0.4, dy: 7, rot: -1.5, sx: 1.02, sy: 0.97, ease: 'easeOut' },
          { t: 1.1, dy: -4, rot: 1.2, sx: 0.99, sy: 1.015, ease: 'easeOutBack' },
          { t: 1.45, dy: 1, rot: 0, sx: 1.005, sy: 0.995, ease: 'easeInOut' },
          { t: 1.8, dy: 0, rot: 0, sx: 1, sy: 1, ease: 'easeInOut' },
        ],
        head: [
          { t: 0.0, dy: 0, rot: 0, ease: 'easeInOut' },
          { t: 0.4, dy: 2, rot: -3, ease: 'easeOut' },
          { t: 1.15, dy: -2, rot: 4, ease: 'easeOutBack' },
          { t: 1.8, dy: 0, rot: 2.5, ease: 'easeInOut' },
        ],
      },
      ik_tracks: {
        right_arm: [
          { t: 0.0, target: g.rHandRest, shoulder_shift: [0, 0], hand_rot: 0, bend_dir: -1, ease: 'easeInOut' },
          { t: 0.15, target: g.rHandRest, shoulder_shift: [0, 0], hand_rot: 0, bend_dir: -1, ease: 'easeInOut' },
          { t: 0.4, target: rAntic, shoulder_shift: [4, -4], hand_rot: -6, bend_dir: -1, ease: 'easeOut' },
          {
            t: 1.05,
            target: [rightWristTarget[0] - 6, rightWristTarget[1] - 4],
            shoulder_shift: [-shoulderPull, 8],
            hand_rot: 5,
            bend_dir: -1,
            ease: 'easeInOutCubic',
          },
          {
            t: 1.35,
            target: rightWristTarget,
            shoulder_shift: [-shoulderPull, 10],
            hand_rot: 8,
            bend_dir: -1,
            ease: 'easeOutBack',
          },
          {
            t: 1.8,
            target: rightWristTarget,
            shoulder_shift: [-shoulderPull, 10],
            hand_rot: 8,
            bend_dir: -1,
            ease: 'easeInOut',
          },
        ],
        left_arm: [
          { t: 0.0, target: g.lHandRest, shoulder_shift: [0, 0], hand_rot: 0, bend_dir: 1, ease: 'easeInOut' },
          { t: 0.15, target: g.lHandRest, shoulder_shift: [0, 0], hand_rot: 0, bend_dir: 1, ease: 'easeInOut' },
          { t: 0.4, target: lAntic, shoulder_shift: [-4, -4], hand_rot: 6, bend_dir: 1, ease: 'easeOut' },
          {
            t: 1.15,
            target: [leftWristTarget[0] + 6, leftWristTarget[1] - 4],
            shoulder_shift: [shoulderPull, 8],
            hand_rot: -5,
            bend_dir: 1,
            ease: 'easeInOutCubic',
          },
          {
            t: 1.45,
            target: leftWristTarget,
            shoulder_shift: [shoulderPull, 10],
            hand_rot: -8,
            bend_dir: 1,
            ease: 'easeOutBack',
          },
          {
            t: 1.8,
            target: leftWristTarget,
            shoulder_shift: [shoulderPull, 10],
            hand_rot: -8,
            bend_dir: 1,
            ease: 'easeInOut',
          },
        ],
      },
      z_order_events: [
        { t: 0.0, order: baseOrder },
        { t: 0.42, order: crossOrder },
      ],
      part_swap_events: hasSmooth
        ? [
            { t: 0.0, bone: 'arm_left', variant: 'default' },
            { t: 0.0, bone: 'arm_right', variant: 'default' },
            { t: 0.55, bone: 'arm_left', variant: 'crossed' },
            { t: 0.55, bone: 'arm_right', variant: 'crossed' },
          ]
        : [],
    };
  }

  if (kind === 'wave') {
    // Natural outward-and-up wave: elbow drops slightly outward (bend_dir = +1 on right arm!)
    const wavePeak = clampPointToCanvas([g.rShoulder[0] + g.armLen * 0.25, g.rShoulder[1] - g.armLen * 0.72], rig, 46);
    const waveLeft = clampPointToCanvas([wavePeak[0] - g.armLen * 0.24, wavePeak[1] - g.armLen * 0.04], rig, 46);
    const waveRight = clampPointToCanvas([wavePeak[0] + g.armLen * 0.16, wavePeak[1] + g.armLen * 0.08], rig, 46);

    const waveOrder = baseOrder.filter((id) => id !== 'arm_right');
    const headIdx = Math.max(0, waveOrder.indexOf('head'));
    waveOrder.splice(headIdx, 0, 'arm_right');

    return {
      version: '1.0',
      character_id: rig.character_id,
      action: actionText || 'vẫy tay chào',
      fps: 30,
      duration: 2.0,
      storyboard: [
        { beat: 'lift', t_start: 0.0, t_end: 0.45, note: 'Đưa tay phải lên cao tự nhiên qua vai' },
        { beat: 'wave_loop', t_start: 0.45, t_end: 1.55, note: 'Vẫy nhẹ cẳng tay và bàn tay 3 nhịp' },
        { beat: 'lower', t_start: 1.55, t_end: 2.0, note: 'Hạ tay mềm mại về tư thế nghỉ' },
      ],
      tracks: {
        torso: [
          { t: 0.0, dy: 0, rot: 0, sx: 1, sy: 1, ease: 'easeInOut' },
          { t: 0.45, dy: -4, rot: -3.5, sx: 0.99, sy: 1.02, ease: 'easeOutBack' },
          { t: 1.0, dy: 2, rot: -2, sx: 1.01, sy: 0.99, ease: 'easeInOut' },
          { t: 1.5, dy: -3, rot: -3.5, sx: 0.99, sy: 1.01, ease: 'easeInOut' },
          { t: 2.0, dy: 0, rot: 0, sx: 1, sy: 1, ease: 'easeInOut' },
        ],
        head: [
          { t: 0.0, rot: 0, ease: 'easeInOut' },
          { t: 0.45, rot: 6, ease: 'easeOutBack' },
          { t: 1.5, rot: 5, ease: 'easeInOut' },
          { t: 2.0, rot: 0, ease: 'easeInOut' },
        ],
      },
      ik_tracks: {
        right_arm: [
          { t: 0.0, target: g.rHandRest, hand_rot: 0, bend_dir: 1, ease: 'easeInOut' },
          { t: 0.45, target: wavePeak, shoulder_shift: [0, -6], hand_rot: -6, bend_dir: 1, ease: 'easeOutBack' },
          { t: 0.72, target: waveLeft, shoulder_shift: [0, -6], hand_rot: -18, bend_dir: 1, ease: 'easeInOut' },
          { t: 1.0, target: waveRight, shoulder_shift: [0, -6], hand_rot: 15, bend_dir: 1, ease: 'easeInOut' },
          { t: 1.28, target: waveLeft, shoulder_shift: [0, -6], hand_rot: -16, bend_dir: 1, ease: 'easeInOut' },
          { t: 1.55, target: wavePeak, shoulder_shift: [0, -6], hand_rot: 0, bend_dir: 1, ease: 'easeInOut' },
          { t: 2.0, target: g.rHandRest, shoulder_shift: [0, 0], hand_rot: 0, bend_dir: 1, ease: 'easeInOutCubic' },
        ],
        left_arm: [
          { t: 0.0, target: g.lHandRest, hand_rot: 0, bend_dir: 1, ease: 'easeInOut' },
          { t: 0.5, target: clampPointToCanvas([g.lHandRest[0] - 8, g.lHandRest[1] - 6], rig), hand_rot: 8, bend_dir: 1, ease: 'easeOut' },
          { t: 2.0, target: g.lHandRest, hand_rot: 0, bend_dir: 1, ease: 'easeInOut' },
        ],
      },
      z_order_events: [
        { t: 0.0, order: baseOrder },
        { t: 0.18, order: waveOrder },
        { t: 1.82, order: baseOrder },
      ],
      part_swap_events: [],
    };
  }

  // happy_bounce
  const legTrack = [
    { t: 0.0, dy: 0, ease: 'easeInOut' },
    { t: 0.22, dy: 4, ease: 'easeOut' },
    { t: 0.5, dy: -22, ease: 'easeOutCubic' },
    { t: 0.8, dy: 2, ease: 'easeInOut' },
    { t: 1.12, dy: -14, ease: 'easeOutCubic' },
    { t: 1.4, dy: 2, ease: 'easeInOut' },
    { t: 1.6, dy: 0, ease: 'easeOut' },
  ];

  return {
    version: '1.0',
    character_id: rig.character_id,
    action: actionText || 'nhún nhảy vui vẻ',
    fps: 30,
    duration: 1.6,
    storyboard: [
      { beat: 'squash_1', t_start: 0.0, t_end: 0.25, note: 'Nhún xuống nén lực' },
      { beat: 'jump_1', t_start: 0.25, t_end: 0.65, note: 'Bật nhẹ lên kèm vung hai tay' },
      { beat: 'land_bounce', t_start: 0.65, t_end: 1.6, note: 'Tiếp đất mềm và nhún nhịp thứ hai' },
    ],
    tracks: {
      leg_left: legTrack,
      leg_right: legTrack,
      torso: [
        { t: 0.0, dy: 0, rot: 0, sx: 1, sy: 1, ease: 'easeInOut' },
        { t: 0.22, dy: 10, rot: -2, sx: 1.06, sy: 0.93, ease: 'easeOut' },
        { t: 0.5, dy: -24, rot: 3, sx: 0.95, sy: 1.05, ease: 'easeOutCubic' },
        { t: 0.8, dy: 6, rot: 1, sx: 1.04, sy: 0.95, ease: 'easeInOut' },
        { t: 1.12, dy: -15, rot: -3, sx: 0.96, sy: 1.04, ease: 'easeOutCubic' },
        { t: 1.4, dy: 4, rot: 0, sx: 1.02, sy: 0.98, ease: 'easeInOut' },
        { t: 1.6, dy: 0, rot: 0, sx: 1, sy: 1, ease: 'easeOut' },
      ],
      head: [
        { t: 0.0, rot: 0, ease: 'easeInOut' },
        { t: 0.22, rot: -4, ease: 'easeOut' },
        { t: 0.5, rot: 6, ease: 'easeOut' },
        { t: 1.12, rot: -6, ease: 'easeInOut' },
        { t: 1.6, rot: 0, ease: 'easeOut' },
      ],
    },
    ik_tracks: {
      left_arm: [
        { t: 0.0, target: g.lHandRest, hand_rot: 0, bend_dir: -1, ease: 'easeInOut' },
        { t: 0.5, target: clampPointToCanvas([g.lShoulder[0] - g.armLen * 0.62, g.lShoulder[1] - g.armLen * 0.45], rig, 42), hand_rot: 10, bend_dir: -1, ease: 'easeOutBack' },
        { t: 0.85, target: g.lHandRest, hand_rot: 0, bend_dir: -1, ease: 'easeInOut' },
        { t: 1.15, target: clampPointToCanvas([g.lShoulder[0] - g.armLen * 0.52, g.lShoulder[1] - g.armLen * 0.32], rig, 42), hand_rot: 8, bend_dir: -1, ease: 'easeOutBack' },
        { t: 1.6, target: g.lHandRest, hand_rot: 0, bend_dir: -1, ease: 'easeInOut' },
      ],
      right_arm: [
        { t: 0.0, target: g.rHandRest, hand_rot: 0, bend_dir: 1, ease: 'easeInOut' },
        { t: 0.5, target: clampPointToCanvas([g.rShoulder[0] + g.armLen * 0.62, g.rShoulder[1] - g.armLen * 0.45], rig, 42), hand_rot: -10, bend_dir: 1, ease: 'easeOutBack' },
        { t: 0.85, target: g.rHandRest, hand_rot: 0, bend_dir: 1, ease: 'easeInOut' },
        { t: 1.15, target: clampPointToCanvas([g.rShoulder[0] + g.armLen * 0.52, g.rShoulder[1] - g.armLen * 0.32], rig, 42), hand_rot: -8, bend_dir: 1, ease: 'easeOutBack' },
        { t: 1.6, target: g.rHandRest, hand_rot: 0, bend_dir: 1, ease: 'easeInOut' },
      ],
    },
    z_order_events: [{ t: 0.0, order: baseOrder }],
    part_swap_events: [],
  };
}
