/**
 * 2D Affine matrix math, hierarchical forward kinematics, and 2-bone IK solver.
 * All matrices follow SVG matrix(a, b, c, d, e, f):
 *   | a  c  e |
 *   | b  d  f |
 *   | 0  0  1 |
 */

export function identityMatrix() {
  return [1, 0, 0, 1, 0, 0];
}

export function multiplyMatrices(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

export function invertMatrix(m) {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-8) return identityMatrix();
  const inv = 1 / det;
  return [
    m[3] * inv,
    -m[1] * inv,
    -m[2] * inv,
    m[0] * inv,
    (m[2] * m[5] - m[3] * m[4]) * inv,
    (m[1] * m[4] - m[0] * m[5]) * inv,
  ];
}

export function transformPoint(m, pt) {
  return [
    m[0] * pt[0] + m[2] * pt[1] + m[4],
    m[1] * pt[0] + m[3] * pt[1] + m[5],
  ];
}

export function translationMatrix(tx, ty) {
  return [1, 0, 0, 1, tx, ty];
}

export function rotationMatrix(rad) {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [c, s, -s, c, 0, 0];
}

export function scaleMatrix(sx, sy) {
  return [sx, 0, 0, sy, 0, 0];
}

export function degToRad(deg) {
  return (deg * Math.PI) / 180;
}

export function radToDeg(rad) {
  return (rad * 180) / Math.PI;
}

export function normalizeAngleRad(a) {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

/**
 * Build local bone transform around rest-pose pivot, supporting bone-axis foreshortening.
 */
export function buildBoneLocalMatrix(bone, pose = {}) {
  const [px, py] = bone.pivot;
  const dx = pose.dx ?? 0;
  const dy = pose.dy ?? 0;
  const rot = degToRad(pose.rot ?? 0);
  const sx = pose.sx ?? 1;
  const sy = pose.sy ?? 1;
  const axisAngle = degToRad(pose.axisAngleDeg ?? 0);

  let m = translationMatrix(-px, -py);
  if (Math.abs(sx - 1) > 1e-5 || Math.abs(sy - 1) > 1e-5) {
    if (Math.abs(axisAngle) > 1e-5) {
      m = multiplyMatrices(rotationMatrix(-axisAngle), m);
      m = multiplyMatrices(scaleMatrix(sx, sy), m);
      m = multiplyMatrices(rotationMatrix(axisAngle), m);
    } else {
      m = multiplyMatrices(scaleMatrix(sx, sy), m);
    }
  }
  if (Math.abs(rot) > 1e-5) {
    m = multiplyMatrices(rotationMatrix(rot), m);
  }
  m = multiplyMatrices(translationMatrix(px + dx, py + dy), m);
  return m;
}

/**
 * Solve 2-bone IK in the parent space of the upper bone.
 * Returns delta rotations (degrees) for upper, lower, and effector bones.
 */
export function solveTwoBoneIK({
  upperPivot,
  lowerPivot,
  effectorPivot,
  targetInParentSpace,
  bendDir = 1,
  lowerLengthScale = 1.0,
  handWorldOrRelativeRot = 0,
}) {
  const ux = lowerPivot[0] - upperPivot[0];
  const uy = lowerPivot[1] - upperPivot[1];
  const L1 = Math.hypot(ux, uy) || 1;
  const upperRestAngle = Math.atan2(uy, ux);

  const lx = effectorPivot[0] - lowerPivot[0];
  const ly = effectorPivot[1] - lowerPivot[1];
  const L2Raw = Math.hypot(lx, ly) || 1;
  const L2 = Math.max(4, L2Raw * lowerLengthScale);
  const lowerRestAngle = Math.atan2(ly, lx);

  const tx = targetInParentSpace[0] - upperPivot[0];
  const ty = targetInParentSpace[1] - upperPivot[1];
  const minDist = Math.abs(L1 - L2) + 0.5;
  const maxDist = L1 + L2 - 0.5;
  const rawDist = Math.hypot(tx, ty) || 1;
  const d = Math.max(minDist, Math.min(maxDist, rawDist));

  const angleToTarget = Math.atan2(ty, tx);
  const cosAlpha = Math.max(-1, Math.min(1, (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d)));
  const alpha = Math.acos(cosAlpha);

  const upperTargetAngle = angleToTarget + bendDir * alpha;
  const upperDeltaRad = normalizeAngleRad(upperTargetAngle - upperRestAngle);

  // Elbow position after upper rotation
  const cosU = Math.cos(upperDeltaRad);
  const sinU = Math.sin(upperDeltaRad);
  const elbowX = upperPivot[0] + ux * cosU - uy * sinU;
  const elbowY = upperPivot[1] + ux * sinU + uy * cosU;

  // Clamped target along direction if unreachable
  const reachScale = rawDist > maxDist ? maxDist / rawDist : (rawDist < minDist ? minDist / rawDist : 1);
  const clampedTargetX = upperPivot[0] + tx * reachScale;
  const clampedTargetY = upperPivot[1] + ty * reachScale;

  const lowerTargetAngle = Math.atan2(clampedTargetY - elbowY, clampedTargetX - elbowX);
  const lowerDeltaRad = normalizeAngleRad(lowerTargetAngle - (lowerRestAngle + upperDeltaRad));

  return {
    upperRotDeg: radToDeg(upperDeltaRad),
    lowerRotDeg: radToDeg(lowerDeltaRad),
    lowerRestAngleDeg: radToDeg(lowerRestAngle),
    handRotDeg: handWorldOrRelativeRot,
  };
}

export function matrixToSvgString(m) {
  const r = (n) => Number(n.toFixed(4));
  return `matrix(${r(m[0])} ${r(m[1])} ${r(m[2])} ${r(m[3])} ${r(m[4])} ${r(m[5])})`;
}

/**
 * Compute a smooth Quadratic Bezier path (S -> C -> W) passing naturally near the elbow E,
 * plus wrist tangent angle (deg) for natural hand orientation.
 */
export function buildSmoothLimbGeometry(S, E, W, tension = 0.78) {
  const midSW = [(S[0] + W[0]) * 0.5, (S[1] + W[1]) * 0.5];
  const Esoft = [
    midSW[0] + (E[0] - midSW[0]) * tension,
    midSW[1] + (E[1] - midSW[1]) * tension,
  ];
  // Solve P(0.5) = Esoft => C = 2*Esoft - 0.5*(S + W)
  const C = [
    2 * Esoft[0] - midSW[0],
    2 * Esoft[1] - midSW[1],
  ];

  // Wrist tangent from C -> W (fallback E -> W)
  let tx = W[0] - C[0];
  let ty = W[1] - C[1];
  if (Math.hypot(tx, ty) < 1e-3) {
    tx = W[0] - E[0];
    ty = W[1] - E[1];
  }
  const wristAngleDeg = radToDeg(Math.atan2(ty, tx));

  const r = (n) => Number(n.toFixed(1));
  return {
    d: `M ${r(S[0])} ${r(S[1])} Q ${r(C[0])} ${r(C[1])} ${r(W[0])} ${r(W[1])}`,
    wristAngleDeg,
    control: C,
  };
}
