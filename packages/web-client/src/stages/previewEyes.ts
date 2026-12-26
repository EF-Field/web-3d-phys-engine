import { CameraControlComponent } from '@ecs/components/rendering/camera/CameraControlComponent';
import { ActiveCameraTag } from '@ecs/components/rendering/camera/ActiveCameraTag';
import type { OrbitView } from '@ecs/components/rendering/camera/CameraControlTypes';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { CameraModeManager } from '@ecs/systems/rendering/CameraModeManager';
import { setFollowView } from '@ecs/systems/rendering/firstPerson';
import { cameraViews } from '../ui/camera/views';

// The first person outside control mode: the orbit camera leaves for the eyes of a character that
// plays its clips, which turn the view with its head, and comes back to where it was. The cursor
// stays free for the UI; a drag looks about. Shared by the stages that show characters.

/** Who the camera can see as: its entity, once it has eyes (`attachEyes`), and a follow offset. */
export interface PreviewEyesSubject {
  entity: Entity;
  // World units from the entity's origin; the follow camera's point before it goes to the eyes
  anchor: readonly [number, number, number];
}

let preview: { target: string; orbit: OrbitView | undefined; locked: boolean } | undefined;

function activeCamera(
  world: World,
): { entity: Entity; control: CameraControlComponent } | undefined {
  const entity = world.getEntitiesWithComponents([ActiveCameraTag, CameraControlComponent])[0];
  const control = entity?.tryGetComponent(CameraControlComponent);
  return control && { entity, control };
}

/** Whether the camera is at the eyes of a character outside control mode. */
export function previewEyesActive(): boolean {
  return preview !== undefined;
}

/** The entity whose eyes the camera is at, if any. */
export function previewEyesTarget(): string | undefined {
  return preview?.target;
}

/**
 * Puts the camera at the subject's eyes, from the orbit camera or another character's. A subject
 * without eyes is refused, and leaves the camera where it is.
 */
export function enterPreviewEyes(world: World, subject: PreviewEyesSubject): void {
  const camera = activeCamera(world);
  const { entity } = subject;
  if (!camera || preview?.target === entity.id) return;
  if (!preview && camera.control.getMode() !== 'orbit') return;
  const from = preview ?? {
    orbit: camera.control.getOrbitGoal(),
    locked: cameraViews().isLocked(),
  };
  preview = { ...from, target: entity.id };
  CameraModeManager.switchToFollowMode(
    world,
    camera.entity,
    { target: entity.id, offset: [...subject.anchor] },
    // Level; the head's own facing gives the yaw
    { yaw: 0, pitch: 0 },
  );
  if (!setFollowView(world, camera.entity, 'first')) leavePreviewEyes(world);
}

/** Gives the camera back to the orbit, where it left it. Returns whether it was at the eyes. */
export function leavePreviewEyes(world: World): boolean {
  if (!preview) return false;
  const { orbit, locked } = preview;
  preview = undefined;
  const camera = activeCamera(world);
  if (camera) {
    CameraModeManager.switchToOrbitMode(camera.entity);
    if (orbit) {
      const { target, ...angles } = orbit;
      cameraViews().setPose(locked ? angles : { ...angles, target }, { animate: false });
    }
  }
  return true;
}

/** Keeps the camera at the eyes of whom the stage shows now: `subject`, or no one's. */
export function followPreviewEyes(world: World, subject: PreviewEyesSubject | undefined): void {
  if (!preview || preview.target === subject?.entity.id) return;
  if (subject) enterPreviewEyes(world, subject);
  else leavePreviewEyes(world);
}
