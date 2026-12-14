import { sampleTrack } from './easing.js';
import {
  buildBoneLocalMatrix,
  identityMatrix,
  invertMatrix,
  multiplyMatrices,
  solveTwoBoneIK,
  transformPoint,
} from './ik.js';

/**
 * Topologically sort bones so parents always evaluate before children.
 */
function topoSortBones(bones) {
  const visited = new Set();
  const order = [];
  function visit(name) {
    if (visited.has(name) || !bones[name]) return;
    visited.add(name);
    const parent = bones[name].parent;
    if (parent && bones[parent]) visit(parent);
    order.push(name);
  }
  for (const name of Object.keys(bones)) visit(name);
  return order;
}

/**
 * Evaluate a single animation frame at time t from rig.json + timeline_ir.json.
 */
export function evaluateFrame(rig, timeline, t) {
  const boneNames = topoSortBones(rig.bones);
  const boneLocalPoses = {};

  // 1. Sample FK tracks
  for (const name of boneNames) {
    const track = timeline.tracks?.[name];
    boneLocalPoses[name] = track
      ? sampleTrack(track, t, { dx: 0, dy: 0, rot: 0, sx: 1, sy: 1 })
      : { dx: 0, dy: 0, rot: 0, sx: 1, sy: 1 };
  }

  // Helper to compute world matrices for current local poses
  const computeWorldMatrices = () => {
    const world = {};
    for (const name of boneNames) {
      const bone = rig.bones[name];
      const localM = buildBoneLocalMatrix(bone, boneLocalPoses[name]);
      if (bone.parent && world[bone.parent]) {
        world[name] = multiplyMatrices(world[bone.parent], localM);
      } else {
        world[name] = localM;
      }
    }
    return world;
  };

  let worldMatrices = computeWorldMatrices();

  // 2. Solve 2-bone IK chains (overriding FK on chain bones)
  if (timeline.ik_tracks && rig.ik_chains) {
    for (const [chainName, chainDef] of Object.entries(rig.ik_chains)) {
      const ikTrack = timeline.ik_tracks[chainName];
      if (!ikTrack || ikTrack.length === 0) continue;

      const ikSample = sampleTrack(ikTrack, t, {
        target: rig.bones[chainDef.effector].pivot,
        shoulder_shift: [0, 0],
        hand_rot: 0,
        lower_sx: 1.0,
        lower_sy: 1.0,
        upper_sx: 1.0,
        bend_dir: chainDef.bend_dir ?? 1,
      });

      const upperBone = rig.bones[chainDef.upper];
      const lowerBone = rig.bones[chainDef.lower];
      const effectorBone = rig.bones[chainDef.effector];
      if (!upperBone || !lowerBone || !effectorBone) continue;

      const sShift = ikSample.shoulder_shift ?? [0, 0];

      const parentWorld = upperBone.parent ? worldMatrices[upperBone.parent] : identityMatrix();
      const parentInv = invertMatrix(parentWorld);

      // Default target is in canvas/world coordinates unless target_space === 'parent'
      const targetLocal = ikSample.target_space === 'parent'
        ? ikSample.target
        : transformPoint(parentInv, ikSample.target);

      const solved = solveTwoBoneIK({
        upperPivot: upperBone.pivot,
        lowerPivot: lowerBone.pivot,
        effectorPivot: effectorBone.pivot,
        targetInParentSpace: [targetLocal[0] - sShift[0], targetLocal[1] - sShift[1]],
        bendDir: ikSample.bend_dir ?? chainDef.bend_dir ?? 1,
        lowerLengthScale: ikSample.lower_sx ?? 1.0,
        handWorldOrRelativeRot: ikSample.hand_rot ?? 0,
      });

      boneLocalPoses[chainDef.upper] = {
        ...boneLocalPoses[chainDef.upper],
        dx: sShift[0],
        dy: sShift[1],
        rot: solved.upperRotDeg,
        sx: ikSample.upper_sx ?? 1.0,
        sy: 1.0,
      };
      boneLocalPoses[chainDef.lower] = {
        ...boneLocalPoses[chainDef.lower],
        rot: solved.lowerRotDeg,
        sx: ikSample.lower_sx ?? 1.0,
        sy: ikSample.lower_sy ?? 1.0,
        axisAngleDeg: solved.lowerRestAngleDeg,
      };
      boneLocalPoses[chainDef.effector] = {
        ...boneLocalPoses[chainDef.effector],
        rot: solved.handRotDeg,
      };

      worldMatrices = computeWorldMatrices();
    }
  }

  // 3. Active z-order
  let zOrder = [...(rig.default_z_order || [])];
  if (Array.isArray(timeline.z_order_events)) {
    const sortedZ = [...timeline.z_order_events].sort((a, b) => a.t - b.t);
    for (const evt of sortedZ) {
      if (t >= evt.t - 1e-5 && Array.isArray(evt.order)) {
        zOrder = [...evt.order];
      }
    }
  }

  // 4. Active part variants (e.g., hand tucked vs default, blink eyes)
  const activeVariants = {};
  for (const [name, bone] of Object.entries(rig.bones)) {
    if (bone.variants && bone.variants.length > 0) {
      activeVariants[name] = bone.variants[0];
    }
  }
  if (Array.isArray(timeline.part_swap_events)) {
    const sortedSwaps = [...timeline.part_swap_events].sort((a, b) => a.t - b.t);
    for (const evt of sortedSwaps) {
      if (t >= evt.t - 1e-5 && evt.bone && evt.variant) {
        activeVariants[evt.bone] = evt.variant;
      }
    }
  }

  return {
    t,
    worldMatrices,
    boneLocalPoses,
    zOrder,
    activeVariants,
  };
}
