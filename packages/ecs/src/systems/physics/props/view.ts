import { frustumPlanes } from '@renderer/webGPU/renderer/frame/frustum';
import { mat4, type ReadonlyMat4, vec3 } from 'gl-matrix';

// What is in view is worked out a call before it is drawn, the camera turning meanwhile: the view
// is taken this much wider and higher
const WIDER = 1.3;

/** Metres: how far out of view a prop may come into it within a call's time. */
export const VIEW_BESIDE = 1;

/**
 * The inward planes about what a camera sees (`viewProjection`), with room for it to turn in a
 * call's time: four numbers a plane, its unit normal and its distance, world units.
 */
export function viewPlanes(viewProjection: ReadonlyMat4): Float32Array {
  const narrowed = mat4.fromScaling(mat4.create(), vec3.fromValues(1 / WIDER, 1 / WIDER, 1));
  const planes = frustumPlanes(mat4.multiply(narrowed, narrowed, viewProjection));
  for (let p = 0; p < planes.length; p += 4) {
    const length = Math.hypot(planes[p], planes[p + 1], planes[p + 2]);
    for (let k = 0; k < 4; k++) planes[p + k] /= length;
  }
  return planes;
}

/** Whether a point lies within the planes (viewPlanes), or no further than `beside` outside one. */
export function inView(
  planes: Float32Array,
  x: number,
  y: number,
  z: number,
  beside: number,
): boolean {
  for (let p = 0; p < planes.length; p += 4) {
    if (planes[p] * x + planes[p + 1] * y + planes[p + 2] * z + planes[p + 3] < -beside)
      return false;
  }
  return true;
}
