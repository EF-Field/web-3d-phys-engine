// The export's Unity values in the engine's frame. The converter mirrors the scene through x
// (Unity is left-handed, the engine right-handed), so every position, direction and rotation
// read from the export takes the same mirror.
import { quat, vec3 } from 'gl-matrix';

const DEGREES = Math.PI / 180;

/** Unity's Quaternion.Euler (degrees): z, then x, then y, all about the parent axes. Unity frame. */
export function unityEuler(x: number, y: number, z: number, out: quat = quat.create()): quat {
  const qx = quat.setAxisAngle(quat.create(), [1, 0, 0], x * DEGREES);
  const qy = quat.setAxisAngle(quat.create(), [0, 1, 0], y * DEGREES);
  const qz = quat.setAxisAngle(quat.create(), [0, 0, 1], z * DEGREES);
  quat.multiply(out, qy, qx);
  return quat.multiply(out, out, qz);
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

/**
 * A color Unity serialized as authored (gamma) in linear: HDRP-derived pipelines multiply the
 * linear color into their light and effect buffers.
 */
export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
