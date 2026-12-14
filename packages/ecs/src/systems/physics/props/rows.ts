import { ROW_FLOATS } from './protocol';

/**
 * A pose (position, then quaternion, at `at` in `pose`) as the rows of an instance record at
 * `offset` in `out`: the rows of its rotation matrix, scaled, each followed by a coordinate of its
 * translation (ROW_FLOATS floats).
 */
export function writeRows(
  out: Float32Array,
  offset: number,
  pose: ArrayLike<number>,
  at: number,
  scale: number,
): void {
  const x = pose[at + 3];
  const y = pose[at + 4];
  const z = pose[at + 5];
  const w = pose[at + 6];
  const xx = 2 * x * x;
  const yy = 2 * y * y;
  const zz = 2 * z * z;
  const xy = 2 * x * y;
  const xz = 2 * x * z;
  const yz = 2 * y * z;
  const wx = 2 * w * x;
  const wy = 2 * w * y;
  const wz = 2 * w * z;
  out[offset] = (1 - yy - zz) * scale;
  out[offset + 1] = (xy - wz) * scale;
  out[offset + 2] = (xz + wy) * scale;
  out[offset + 3] = pose[at];
  out[offset + 4] = (xy + wz) * scale;
  out[offset + 5] = (1 - xx - zz) * scale;
  out[offset + 6] = (yz - wx) * scale;
  out[offset + 7] = pose[at + 1];
  out[offset + 8] = (xz - wy) * scale;
  out[offset + 9] = (yz + wx) * scale;
  out[offset + 10] = (1 - xx - yy) * scale;
  out[offset + 11] = pose[at + 2];
}

/** Floats of a drawn pose: position, quaternion, scale. */
export const POSE_FLOATS = 8;

/**
 * The pose the rows at `offset` in `rows` were written with (writeRows), at `at` in `out`
 * (POSE_FLOATS floats); scale 0 for degenerate rows, which draw nothing.
 */
export function readPose(
  rows: ArrayLike<number>,
  offset: number,
  out: Float32Array,
  at: number,
): void {
  const m00 = rows[offset];
  const m01 = rows[offset + 1];
  const m02 = rows[offset + 2];
  const m10 = rows[offset + 4];
  const m11 = rows[offset + 5];
  const m12 = rows[offset + 6];
  const m20 = rows[offset + 8];
  const m21 = rows[offset + 9];
  const m22 = rows[offset + 10];
  out[at] = rows[offset + 3];
  out[at + 1] = rows[offset + 7];
  out[at + 2] = rows[offset + 11];
  const scale = Math.hypot(m00, m10, m20);
  out[at + 7] = scale;
  if (scale === 0) {
    out[at + 3] = 0;
    out[at + 4] = 0;
    out[at + 5] = 0;
    out[at + 6] = 1;
    return;
  }
  const r00 = m00 / scale;
  const r01 = m01 / scale;
  const r02 = m02 / scale;
  const r10 = m10 / scale;
  const r11 = m11 / scale;
  const r12 = m12 / scale;
  const r20 = m20 / scale;
  const r21 = m21 / scale;
  const r22 = m22 / scale;
  const trace = r00 + r11 + r22;
  if (trace > 0) {
    const s = 2 * Math.sqrt(1 + trace);
    out[at + 6] = s / 4;
    out[at + 3] = (r21 - r12) / s;
    out[at + 4] = (r02 - r20) / s;
    out[at + 5] = (r10 - r01) / s;
  } else if (r00 > r11 && r00 > r22) {
    const s = 2 * Math.sqrt(1 + r00 - r11 - r22);
    out[at + 6] = (r21 - r12) / s;
    out[at + 3] = s / 4;
    out[at + 4] = (r01 + r10) / s;
    out[at + 5] = (r02 + r20) / s;
  } else if (r11 > r22) {
    const s = 2 * Math.sqrt(1 + r11 - r00 - r22);
    out[at + 6] = (r02 - r20) / s;
    out[at + 3] = (r01 + r10) / s;
    out[at + 4] = s / 4;
    out[at + 5] = (r12 + r21) / s;
  } else {
    const s = 2 * Math.sqrt(1 + r22 - r00 - r11);
    out[at + 6] = (r10 - r01) / s;
    out[at + 3] = (r02 + r20) / s;
    out[at + 4] = (r12 + r21) / s;
    out[at + 5] = s / 4;
  }
}

/**
 * The pose `t` of the way (0..1) from the pose at `at` in `from` to that in `to`, written at `at`
 * in `out`: the translation and scale lerped, the rotation nlerped the short way. A pose that
 * draws nothing at either end is not blended: `to`'s is taken as it is.
 */
export function blendPose(
  out: Float32Array,
  from: Float32Array,
  to: Float32Array,
  at: number,
  t: number,
): void {
  const fromScale = from[at + 7];
  const toScale = to[at + 7];
  if (t >= 1 || fromScale === 0 || toScale === 0) {
    for (let k = 0; k < POSE_FLOATS; k++) out[at + k] = to[at + k];
    return;
  }
  const ax = from[at + 3];
  const ay = from[at + 4];
  const az = from[at + 5];
  const aw = from[at + 6];
  const bx = to[at + 3];
  const by = to[at + 4];
  const bz = to[at + 5];
  const bw = to[at + 6];
  const far = ax * bx + ay * by + az * bz + aw * bw < 0 ? -t : t;
  const near = 1 - t;
  const x = ax * near + bx * far;
  const y = ay * near + by * far;
  const z = az * near + bz * far;
  const w = aw * near + bw * far;
  const length = Math.sqrt(x * x + y * y + z * z + w * w);
  out[at] = from[at] + (to[at] - from[at]) * t;
  out[at + 1] = from[at + 1] + (to[at + 1] - from[at + 1]) * t;
  out[at + 2] = from[at + 2] + (to[at + 2] - from[at + 2]) * t;
  out[at + 3] = x / length;
  out[at + 4] = y / length;
  out[at + 5] = z / length;
  out[at + 6] = w / length;
  out[at + 7] = fromScale + (toScale - fromScale) * t;
}
