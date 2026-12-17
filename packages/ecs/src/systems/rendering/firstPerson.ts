import { mat4, vec3 } from 'gl-matrix';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { EyesComponent } from '../../components/rendering/EyesComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import { ActiveCameraTag } from '../../components/rendering/camera/ActiveCameraTag';
import { CameraControlComponent } from '../../components/rendering/camera/CameraControlComponent';
import { SkillCameraComponent } from '../../components/rendering/camera/SkillCameraComponent';
import type { Entity } from '../../core/ecs/Entity';
import type { World } from '../../core/ecs/World';

/** The first-person lens: its vertical field of view, degrees. */
export const firstPersonSettings = { fov: 60 };

// Elevation of the eye's view, radians either way (positive looks down)
export const FIRST_PERSON_PITCH = 1.4;
// A camera no further from the head joint than the eyes and this much more, in units of the
// model's scale, is inside the head: past the skull, short of where a lens on the face stands
const HEAD_MARGIN = 0.15;

const world4 = mat4.create();
const joint = vec3.create();
const eye = vec3.create();

/** The character the camera sees as, when it follows one with eyes in first person. */
export function firstPersonOf(world: World, control: CameraControlComponent): Entity | undefined {
  const config = control.getFollowConfig();
  if (control.getMode() !== 'follow' || config?.view !== 'first' || !config.target) {
    return undefined;
  }
  const target = world.getEntityById(config.target);
  return target?.tryGetComponent(EyesComponent) ? target : undefined;
}

/**
 * Puts a following camera at its target's eyes, or back behind it. Refused, returning false,
 * while a skill's camera has the view, for a target without eyes and outside follow mode.
 */
export function setFollowView(world: World, camera: Entity, view: 'third' | 'first'): boolean {
  const control = camera.tryGetComponent(CameraControlComponent);
  const config = control?.getFollowConfig();
  const state = control?.getFollowState();
  if (!control || control.getMode() !== 'follow' || !config?.target || !state) return false;
  const target = world.getEntityById(config.target);
  if (!target || target.tryGetComponent(SkillCameraComponent)?.playing) return false;
  if (view === 'first' && !target.tryGetComponent(EyesComponent)) return false;
  control.updateConfig({ follow: { view } });
  state.eye = undefined;
  state.headYaw = undefined;
  if (view === 'third') {
    state.pitch = Math.max(config.minPitch, Math.min(config.maxPitch, state.pitch));
  } else {
    state.pitch = Math.max(-FIRST_PERSON_PITCH, Math.min(FIRST_PERSON_PITCH, state.pitch));
  }
  return true;
}

/**
 * The entity's head joint and the middle of its eyes this frame, world space; false before its
 * first pose.
 */
export function headPoints(entity: Entity, head: vec3, eye: vec3): boolean {
  const eyes = entity.tryGetComponent(EyesComponent);
  const worlds = entity.tryGetComponent(SkeletonComponent)?.worldMatrices;
  const transform = entity.tryGetComponent(Transform3DComponent);
  if (!eyes || !worlds || !transform) return false;
  const { node, point } = eyes;
  const posed = worlds.subarray(node * 16, node * 16 + 16) as mat4;
  transform.getWorldMatrix(world4);
  vec3.transformMat4(head, mat4.getTranslation(head, posed), world4);
  vec3.transformMat4(eye, vec3.transformMat4(eye, point, posed), world4);
  return true;
}

/** Where the active camera is, when it is a first-person one; undefined otherwise. */
export function firstPersonCamera(world: World): vec3 | undefined {
  for (const camera of world.getEntitiesWithComponents([
    CameraControlComponent,
    Transform3DComponent,
    ActiveCameraTag,
  ])) {
    const control = camera.getComponent<CameraControlComponent>(
      CameraControlComponent.componentName,
    );
    if (!firstPersonOf(world, control)) continue;
    const [x, y, z] = camera
      .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
      .getPosition();
    return vec3.fromValues(x, y, z);
  }
  return undefined;
}

/**
 * The head's mesh instances when a first-person camera at `camera` is inside the head, which
 * then is not drawn to it (its shadow is). Judged by where the camera stands, so a skill's lens
 * that takes the view away from the eyes sees the head.
 */
export function headAround(
  entity: Entity,
  camera: vec3 | undefined,
): ReadonlySet<number> | undefined {
  if (!camera || !headPoints(entity, joint, eye)) return undefined;
  // world4 holds the entity's frame headPoints just read
  const margin = HEAD_MARGIN * Math.hypot(world4[0], world4[1], world4[2]);
  if (vec3.distance(joint, camera) > vec3.distance(joint, eye) + margin) return undefined;
  return entity.tryGetComponent(EyesComponent)?.head;
}
