import { isMobileDevice } from '@ecs/utils/platform';
import { applyHGRPClipCloth } from '@hgrp/prefabs/animator';
import { isHGRPOwnOutfit } from '@hgrp/prefabs/dress';
import type { HGRPStageCharacter } from './characters';

/**
 * Has the character's bone cloth run by default while it is drawn in parts, whose skirts its
 * clips alone do not keep clear of the body, and not while it is its complete model, in its own
 * clothes. Never on a phone, which cannot spare the GPU pass. To call once what it is drawn as
 * has changed.
 */
export function applyHGRPPartsCloth(character: HGRPStageCharacter): void {
  const { wardrobe } = character;
  const inParts =
    wardrobe !== undefined &&
    (wardrobe.self !== undefined ||
      (wardrobe.outfit !== wardrobe.own && !isHGRPOwnOutfit(wardrobe, wardrobe.outfit)));
  character.clothByDefault = inParts && !isMobileDevice();
  applyHGRPClipCloth(character);
}
