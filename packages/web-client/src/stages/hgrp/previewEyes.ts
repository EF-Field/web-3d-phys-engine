import type { World } from '@ecs/core/ecs/World';
import { attachHGRPEyes } from '@hgrp/prefabs/eyes';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import {
  enterPreviewEyes,
  followPreviewEyes,
  leavePreviewEyes,
  previewEyesActive,
  previewEyesTarget,
} from '../previewEyes';
import type { HGRPStageCharacter } from './characters';

// The HGRP stage's side of the shared preview first person (../previewEyes.ts): a character's
// eyes come from its model, its follow anchor from the stage layout.

/** Whether the camera is at the eyes of a character outside control mode. */
export function hgrpPreviewEyes(): boolean {
  return previewEyesActive();
}

/**
 * Puts the camera at `character`'s eyes, from the orbit camera or another character's. A
 * character without eyes is refused, and leaves the camera where it is.
 */
export function enterHGRPPreviewEyes(world: World, character: HGRPStageCharacter): void {
  const { entity } = character;
  const model = assetRegistry.getAssetDescriptor<'gltf'>(character.assetId)?.rawData as
    | GLTFModel
    | undefined;
  if (!entity || !model || previewEyesTarget() === entity.id) return;
  attachHGRPEyes(world, entity, model, character.headJoint);
  enterPreviewEyes(world, { entity, anchor: character.anchor });
}

/** Gives the camera back to the orbit, where it left it. Returns whether it was at the eyes. */
export function leaveHGRPPreviewEyes(world: World): boolean {
  return leavePreviewEyes(world);
}

/** Keeps the camera at the eyes of whom the stage shows now: `subject`, or no one's. */
export function followHGRPPreviewEyes(world: World, subject: HGRPStageCharacter | undefined): void {
  if (!previewEyesActive() || previewEyesTarget() === subject?.entity?.id) return;
  if (subject?.entity) enterHGRPPreviewEyes(world, subject);
  else leavePreviewEyes(world);
}
