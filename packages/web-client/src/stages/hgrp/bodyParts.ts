import { wearOutfit } from '@ecs/entities/wardrobeChange';
import type { Outfit } from '@ecs/wardrobe/outfit';
import type { HGRPContent } from '@hgrp/content';
import {
  dressHGRPCharacter,
  enterHGRPWardrobe,
  type HGRPWardrobe,
  hgrpWardrobeEntities,
  hgrpWardrobeMissing,
  hgrpWornSources,
  loadHGRPWardrobeModel,
  releaseHGRPWardrobeModels,
} from '@hgrp/prefabs/dress';

// Which items stand in for pieces of the shared bodies (their feet) wherever a character wears
// nothing there: a choice for each body, kept for the browser. What is not chosen is as the
// asset set has it.

const STORAGE_KEY = 'hgrp.bodyParts';

/** By body and slot the item chosen, '' for the body's own. */
type BodyParts = Record<string, Record<string, string>>;

function readChoices(): BodyParts {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as BodyParts;
  } catch (error) {
    console.warn('[hgrp] the choice of body parts cannot be read:', error);
    return {};
  }
}

const choices = readChoices();

/** The item chosen for a body's slot, '' for the body's own; undefined where nobody chose. */
export const chosenHGRPBodyPart = (bodyId: string, slot: string): string | undefined =>
  choices[bodyId]?.[slot];

export function storeHGRPBodyPart(bodyId: string, slot: string, item: string): void {
  choices[bodyId] = { ...choices[bodyId], [slot]: item };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(choices));
  } catch (error) {
    console.warn('[hgrp] the choice of body parts is not kept:', error);
  }
}

// The parts of the body the wardrobe is worn on, of those its catalog has
function hgrpBodyParts({ bodyId, base, parts, catalog }: HGRPWardrobe): Outfit {
  const chosen = { ...(base?.parts ?? parts), ...(bodyId ? choices[bodyId] : undefined) };
  return Object.fromEntries(
    Object.entries(chosen).filter(([, item]) => catalog.some(({ id }) => id === item)),
  );
}

/**
 * Draws the wardrobe's character in `outfit` on its body with the parts chosen for that, once the
 * models the two come from are loaded; not at all where `current` no longer holds by then. What
 * is worn no longer is taken off stage.
 */
export async function drawHGRPOutfit(
  content: HGRPContent,
  wardrobe: HGRPWardrobe,
  outfit: Outfit,
  current: () => boolean,
): Promise<void> {
  wardrobe.parts = hgrpBodyParts(wardrobe);
  await wearOutfit({
    load: async () => {
      await enterHGRPWardrobe(content, wardrobe, 'high');
      await Promise.all(
        hgrpWardrobeMissing(wardrobe, hgrpWornSources(wardrobe, outfit)).map((source) =>
          loadHGRPWardrobeModel(content, wardrobe, source, 'high'),
        ),
      );
    },
    entities: () => hgrpWardrobeEntities(wardrobe),
    current,
    dress: () => dressHGRPCharacter(wardrobe, outfit),
  });
  // Also of a change another overtook: what it loaded may be worn by neither
  releaseHGRPWardrobeModels(wardrobe);
}
