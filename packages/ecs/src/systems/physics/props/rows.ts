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
