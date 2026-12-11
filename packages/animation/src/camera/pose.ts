import { mat3, quat, vec3, type ReadonlyVec3 } from 'gl-matrix';

/** A camera's pose: where it is, its rotation (looking along local +Z, +Y up), its lens. */
export interface CameraPose {
  position: vec3;
  rotation: quat;
  // Vertical field of view, degrees
  fov: number;
}

/** A camera animation: its pose at a time, in the frame it was authored in. */
export type CameraSampler = (time: number, out: CameraPose) => void;

export function createCameraPose(): CameraPose {
  return { position: vec3.create(), rotation: quat.create(), fov: 0 };
}

const DEGREES = Math.PI / 180;
const FORWARD: ReadonlyVec3 = [0, 0, 1];
const DEFAULT_UP: ReadonlyVec3 = [0, 1, 0];
const axes = mat3.create();
const x = vec3.create();
const y = vec3.create();
const z = vec3.create();

/** The rotation that turns local +Z onto `forward`, +Y as near `up` as it can. */
export function lookRotation(out: quat, forward: ReadonlyVec3, up: ReadonlyVec3 = DEFAULT_UP): quat {
  vec3.normalize(z, forward);
  vec3.cross(x, up, z);
  if (vec3.squaredLength(x) < 1e-12) return quat.rotationTo(out, FORWARD, z);
  vec3.normalize(x, x);
  vec3.cross(y, z, x);
  mat3.set(axes, x[0], x[1], x[2], y[0], y[1], y[2], z[0], z[1], z[2]);
  return quat.normalize(out, quat.fromMat3(out, axes));
}

/** Unity's Quaternion.Euler (degrees): z, then x, then y, all about the parent axes (q = qy * qx * qz). */
export function eulerDegZXY(out: quat, dx: number, dy: number, dz: number): quat {
  const hx = dx * DEGREES * 0.5;
  const hy = dy * DEGREES * 0.5;
  const hz = dz * DEGREES * 0.5;
  const sx = Math.sin(hx);
  const cx = Math.cos(hx);
  const sy = Math.sin(hy);
  const cy = Math.cos(hy);
  const sz = Math.sin(hz);
  const cz = Math.cos(hz);
  out[0] = cy * sx * cz + sy * cx * sz;
  out[1] = sy * cx * cz - cy * sx * sz;
  out[2] = cy * cx * sz - sy * sx * cz;
  out[3] = cy * cx * cz + sy * sx * sz;
  return out;
}
