import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { ActiveCameraTag } from '../../components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '../../components/rendering/camera/Camera3DComponent';
import type { World } from '../../core/ecs/World';
import { mat4, vec3 } from 'gl-matrix';

export interface ActiveCameraLens {
  /** Vertical FOV in radians. */
  fovRad: number;
  aspect: number;
  near: number;
  far: number;
  /** Unit camera forward vector in world space (`-cameraWorld[8..10]`). */
  forward: [number, number, number];
}

/**
 * Shared active-camera frame reader for rendering systems: writes the active camera's world
 * position into `outPosition`, view matrix into `viewScratch`, inverse view (camera world)
 * matrix into `outCameraWorld`, and optionally lens/forward metadata into `outLens`.
 * Returns whether an invertible active camera exists.
 */
export function readActiveCameraFrame(
  world: World,
  outPosition: vec3,
  viewScratch: mat4,
  outCameraWorld: mat4,
  outLens?: ActiveCameraLens,
): boolean {
  const [camera] = world.getEntitiesWithComponents([
    Camera3DComponent,
    ActiveCameraTag,
    Transform3DComponent,
  ]);
  const camTransform = camera?.tryGetComponent(Transform3DComponent);
  const camComp = camera?.tryGetComponent(Camera3DComponent);
  if (!camTransform || !camComp) return false;
  const pos = camTransform.getPosition();
  vec3.set(outPosition, pos[0], pos[1], pos[2]);
  mat4.lookAt(viewScratch, pos, camComp.getTarget(), camComp.getUp());
  if (mat4.invert(outCameraWorld, viewScratch) === null) return false;
  if (outLens) {
    outLens.fovRad = (camComp.fov * Math.PI) / 180;
    outLens.aspect = camComp.aspectRatio;
    outLens.near = camComp.near;
    outLens.far = camComp.far;
    const fx = -outCameraWorld[8];
    const fy = -outCameraWorld[9];
    const fz = -outCameraWorld[10];
    const len = Math.hypot(fx, fy, fz) || 1;
    outLens.forward[0] = fx / len;
    outLens.forward[1] = fy / len;
    outLens.forward[2] = fz / len;
  }
  return true;
}
