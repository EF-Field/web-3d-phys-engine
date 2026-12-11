// The export's Unity values in the engine's frame. The converter mirrors the scene through x
// (Unity is left-handed, the engine right-handed), so every position, direction and rotation
// read from the export takes the same mirror.
import { eulerDegZXY } from '@animation/camera/pose';
import { srgbToLinear } from '@renderer/math/color';
import { quat, vec3 } from 'gl-matrix';

/** Unity's Quaternion.Euler (degrees): z, then x, then y, all about the parent axes. Unity frame. */
export function unityEuler(x: number, y: number, z: number, out: quat = quat.create()): quat {
  return eulerDegZXY(out, x, y, z);
}

/** A Unity rotation in the x-mirrored space, in place: M R M with M = diag(-1, 1, 1). */
export function mirrorRotation(q: quat): quat {
  return quat.set(q, q[0], -q[1], -q[2], q[3]);
}

/** A Unity Euler rotation (degrees) in the engine's frame. */
export function unityRotation({ x, y, z }: { x: number; y: number; z: number }): quat {
  return mirrorRotation(unityEuler(x, y, z));
}

/** A Unity position or direction in the engine's frame. */
export function unityVector({ x, y, z }: { x: number; y: number; z: number }): vec3 {
  return vec3.fromValues(-x, y, z);
}

export { srgbToLinear };
