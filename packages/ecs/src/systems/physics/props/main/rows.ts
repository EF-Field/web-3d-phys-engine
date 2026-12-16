/**
 * A pose (position, then quaternion, at `at` in `pose`) as the rows of an instance record at
 * `offset` in `out`: the rows of its rotation matrix, scaled, each followed by a coordinate of its
 * translation (twelve floats: the renderer's MESH_INSTANCE row0..row2).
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

/**
 * Rows written at `offset` (writeRows) made those of a box stretched along its own axes by the
 * three numbers at `at` in `by`: what a flat face's normal is turned by stays its direction.
 */
export function stretchRows(
  out: Float32Array,
  offset: number,
  by: ArrayLike<number>,
  at = 0,
): void {
  for (let row = offset; row < offset + 12; row += 4) {
    out[row] *= by[at];
    out[row + 1] *= by[at + 1];
    out[row + 2] *= by[at + 2];
  }
}

/** The pose at `at` in `from`, written there in `out`. */
export function copyPose(out: Float32Array, from: Float32Array, at: number): void {
  out[at] = from[at];
  out[at + 1] = from[at + 1];
  out[at + 2] = from[at + 2];
  out[at + 3] = from[at + 3];
  out[at + 4] = from[at + 4];
  out[at + 5] = from[at + 5];
  out[at + 6] = from[at + 6];
  out[at + 7] = from[at + 7];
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
    copyPose(out, to, at);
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
