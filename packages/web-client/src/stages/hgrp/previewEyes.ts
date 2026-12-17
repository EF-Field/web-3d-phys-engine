import { CameraControlComponent } from '@ecs/components/rendering/camera/CameraControlComponent';
import { ActiveCameraTag } from '@ecs/components/rendering/camera/ActiveCameraTag';
import type { OrbitView } from '@ecs/components/rendering/camera/CameraControlTypes';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { CameraModeManager } from '@ecs/systems/rendering/CameraModeManager';
import { setFollowView } from '@ecs/systems/rendering/firstPerson';
import { attachHGRPEyes } from '@hgrp/prefabs/eyes';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import { cameraViews } from '../../ui/camera/views';
import type { HGRPStageCharacter } from './characters';

// The first person outside control mode: the orbit camera leaves for the eyes of a character that
// plays its clips, which turn the view with its head, and comes back to where it was. The cursor
// stays free for the UI; a drag looks about.

let preview: { target: string; orbit: OrbitView | undefined; locked: boolean } | undefined;

function activeCamera(
  world: World,
): { entity: Entity; control: CameraControlComponent } | undefined {
  const entity = world.getEntitiesWithComponents([ActiveCameraTag, CameraControlComponent])[0];
  const control = entity?.tryGetComponent(CameraControlComponent);
  return control && { entity, control };
}

/** Whether the camera is at the eyes of a character outside control mode. */
export function hgrpPreviewEyes(): boolean {
  return preview !== undefined;
}

/**
 * Puts the camera at `character`'s eyes, from the orbit camera or another character's. A
 * character without eyes is refused, and leaves the camera where it is.
 */
export function enterHGRPPreviewEyes(world: World, character: HGRPStageCharacter): void {
  const camera = activeCamera(world);
  const { entity } = character;
  const model = assetRegistry.getAssetDescriptor<'gltf'>(character.assetId)?.rawData as
    | GLTFModel
    | undefined;
  if (!camera || !entity || !model || preview?.target === entity.id) return;
  if (!preview && camera.control.getMode() !== 'orbit') return;
  attachHGRPEyes(world, entity, model, character.headJoint);
  const from = preview ?? {
    orbit: camera.control.getOrbitGoal(),
    locked: cameraViews().isLocked(),
  };
  preview = { ...from, target: entity.id };
  CameraModeManager.switchToFollowMode(
    camera.entity,
    { target: entity.id, offset: [...character.anchor], wheelChangesView: false },
    // Level; the head's own facing gives the yaw
    { yaw: 0, pitch: 0 },
  );
  if (!setFollowView(world, camera.entity, 'first')) leaveHGRPPreviewEyes(world);
}

/** Gives the camera back to the orbit, where it left it. Returns whether it was at the eyes. */
export function leaveHGRPPreviewEyes(world: World): boolean {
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
export function followHGRPPreviewEyes(world: World, subject: HGRPStageCharacter | undefined): void {
  if (!preview || preview.target === subject?.entity?.id) return;
  if (subject?.entity) enterHGRPPreviewEyes(world, subject);
  else leaveHGRPPreviewEyes(world);
}
