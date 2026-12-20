import type { ReadonlyMat4 } from 'gl-matrix';
import type { Vec3 } from '../../../types/base';

const PLANES = 6;

/**
 * The six planes of a view-projection matrix's frustum (Gribb & Hartmann), four floats each
 * (normal xyz, distance w), facing inward. The last two bound the 0..1 depth WebGPU clips at,
 * whichever way it runs: a camera's is reversed (frame/sceneDepth.ts), a shadow light's is not.
 */
export function frustumPlanes(viewProjection: ReadonlyMat4, out = new Float32Array(PLANES * 4)) {
  const m = viewProjection;
  // Row r of the column-major matrix: m[r], m[r + 4], m[r + 8], m[r + 12]
  const row = (r: number, sign: number, p: number) => {
    out[p * 4] = m[3] + sign * m[r];
    out[p * 4 + 1] = m[7] + sign * m[r + 4];
    out[p * 4 + 2] = m[11] + sign * m[r + 8];
    out[p * 4 + 3] = m[15] + sign * m[r + 12];
  };
  row(0, 1, 0); // left
  row(0, -1, 1); // right
  row(1, 1, 2); // bottom
  row(1, -1, 3); // top
  out.set([m[2], m[6], m[10], m[14]], 16); // depth 0
  row(2, -1, 5); // depth 1
  return out;
}

/**
 * Whether an axis-aligned box may be in view: false only when the box lies wholly behind one
 * plane (its corner farthest along the plane's normal is behind it). A box near a frustum
 * corner can pass while out of view; it is never rejected while in view.
 */
export function boxInFrustum(planes: Float32Array, min: Vec3, max: Vec3): boolean {
  for (let p = 0; p < PLANES; p++) {
    const nx = planes[p * 4];
    const ny = planes[p * 4 + 1];
    const nz = planes[p * 4 + 2];
    const d =
      nx * (nx >= 0 ? max[0] : min[0]) +
      ny * (ny >= 0 ? max[1] : min[1]) +
      nz * (nz >= 0 ? max[2] : min[2]) +
      planes[p * 4 + 3];
    if (d < 0) return false;
  }
  return true;
}
