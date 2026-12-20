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

const axes = mat3.create();
const x = vec3.create();
const y = vec3.create();
const z = vec3.create();

/** The rotation that turns local +Z onto `forward`, +Y as near `up` as it can. */
export function lookRotation(out: quat, forward: ReadonlyVec3, up: ReadonlyVec3): quat {
  vec3.normalize(z, forward);
  vec3.cross(x, up, z);
  vec3.normalize(x, x);
  vec3.cross(y, z, x);
  mat3.set(axes, x[0], x[1], x[2], y[0], y[1], y[2], z[0], z[1], z[2]);
  return quat.normalize(out, quat.fromMat3(out, axes));
}
