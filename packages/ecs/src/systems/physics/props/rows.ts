import { mat3 } from 'gl-matrix';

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
  m: mat3,
): void {
  mat3.fromQuat(m, [pose[at + 3], pose[at + 4], pose[at + 5], pose[at + 6]]);
  // Column-major: row i is m[i], m[i + 3], m[i + 6]
  for (let row = 0; row < 3; row++) {
    out[offset + row * 4] = m[row] * scale;
    out[offset + row * 4 + 1] = m[row + 3] * scale;
    out[offset + row * 4 + 2] = m[row + 6] * scale;
    out[offset + row * 4 + 3] = pose[at + row];
  }
}
