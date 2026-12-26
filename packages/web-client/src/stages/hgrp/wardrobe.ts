import type { World } from '@ecs/core/ecs/World';
import { planOutfit } from '@ecs/wardrobe/outfit';
import { closeHGRPWardrobe } from '@hgrp/prefabs/dress';
import { drawHGRPOutfit, storeHGRPBodyPart } from './bodyParts';
import { hgrpContent, type HGRPStageCharacter, hgrpStage } from './characters';
import { applyHGRPPartsCloth } from './partsCloth';
import { trackWardrobeLoad } from '../wardrobeLoad';

// The characters whose change of clothes is still loading
const pending = new Set<HGRPStageCharacter>();

export const isHGRPWardrobePending = (character: HGRPStageCharacter) => pending.has(character);

/**
 * Wears the item given for each slot named ('' empties the slot), loading the models the items
 * come from first; what the other slots hold stays but for what the new items leave no room for
 * (changeOutfit). The last change asked for is the one drawn:
 * an earlier one still loading gives way.
 */
export async function wearHGRPItems(
  world: World,
  character: HGRPStageCharacter,
  change: Readonly<Record<string, string>>,
  onChange: () => void,
): Promise<void> {
  const wardrobe = character.wardrobe;
  if (!wardrobe) throw new Error(`[hgrp] ${character.label} has no wardrobe`);
  const { outfit } = planOutfit(wardrobe.outfit, wardrobe.catalog, change);
  wardrobe.outfit = outfit;
  const current = () => character.wardrobe === wardrobe && wardrobe.outfit === outfit;
  pending.add(character);
  onChange();
  try {
    await trackWardrobeLoad(character.assetId, () =>
      drawHGRPOutfit(hgrpContent(), wardrobe, outfit, current),
    );
    if (current()) applyHGRPPartsCloth(character);
  } finally {
    if (current()) pending.delete(character);
    onChange();
  }
}

/**
 * Makes `item` ('' for the body's own) the part body `bodyId` has in `slot` wherever nothing is
 * worn there, and draws every character on stage that is dressed on that body with it.
 */
export async function setHGRPBodyPart(
  world: World,
  bodyId: string,
  slot: string,
  item: string,
  onChange: () => void,
): Promise<void> {
  storeHGRPBodyPart(bodyId, slot, item);
  await Promise.all(
    hgrpStage.characters
      .filter(({ wardrobe }) => wardrobe?.bodyId === bodyId && wardrobe.dressed)
      .map((character) => wearHGRPItems(world, character, {}, onChange)),
  );
}

/**
 * Takes off everything worn and draws the character as the set has it: its complete model,
 * nothing of its wardrobe on stage. A change of clothes still loading gives way.
 */
export function leaveHGRPWardrobe(character: HGRPStageCharacter, onChange: () => void): void {
  const wardrobe = character.wardrobe;
  if (!wardrobe) return;
  closeHGRPWardrobe(wardrobe);
  applyHGRPPartsCloth(character);
  pending.delete(character);
  // A base body undressed still has the parts chosen for it
  if (wardrobe.self) {
    void drawHGRPOutfit(
      hgrpContent(),
      wardrobe,
      wardrobe.outfit,
      () => character.wardrobe === wardrobe && wardrobe.outfit === wardrobe.own,
    ).catch((error: unknown) => console.warn(`[hgrp] ${character.label}: body not drawn`, error));
  }
  onChange();
}
