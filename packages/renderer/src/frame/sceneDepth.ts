import { mat4 } from 'gl-matrix';

/**
 * The depth of everything drawn through the frame's camera runs backwards: 1 at the near plane, 0
 * at the far one. Perspective crowds depth toward the far plane's value, and a float is finest
 * around 0, so the two cancel and surfaces millimetres apart stay apart at any distance. With
 * depth growing from 0 to 1, they would fall on one value a few tens of metres away.
 *
 * A shadow map's depth is its light's own and runs forward: an orthographic one is spread evenly.
 */

/** What the scene's depth is cleared to: nothing drawn, the far plane */
export const SCENE_DEPTH_CLEAR = 0;

const REVERSED: Partial<Record<GPUCompareFunction, GPUCompareFunction>> = {
  less: 'greater',
  'less-equal': 'greater-equal',
  greater: 'less',
  'greater-equal': 'less-equal',
};

/**
 * The compare function a pipeline tests the scene's depth with, of a test stated by distance:
 * 'less' passes what is nearer. Materials and pipeline keys state theirs by distance, as Unity's
 * _ZTest does, and only a pipeline's descriptor takes this.
 */
export function sceneDepthCompare(byDistance: GPUCompareFunction): GPUCompareFunction {
  return REVERSED[byDistance] ?? byDistance;
}

/** A camera's perspective projection; fov is vertical, in radians */
export function perspectiveProjection(
  out: mat4,
  fov: number,
  aspect: number,
  near: number,
  far: number,
): mat4 {
  return mat4.perspectiveZO(out, fov, aspect, far, near);
}

/** A camera's orthographic projection */
export function orthographicProjection(
  out: mat4,
  left: number,
  right: number,
  bottom: number,
  top: number,
  near: number,
  far: number,
): mat4 {
  return mat4.orthoZO(out, left, right, bottom, top, far, near);
}
