import { wardrobeItems } from '@ecs/wardrobe/cooked';
import type { WardrobeEntry, WardrobeItem } from '@ecs/wardrobe/outfit';
import type { WuwaGarment, WuwaPartCondition, WuwaWardrobeIndex } from '../formats/preset';

/** The slot whose item's model plays a dressed body's clips: a character's clips are its face's. */
export const WUWA_LEAD_SLOT = 'face';

/** The joints of a body type's main skeleton: what every model of its wardrobe shares with the body. */
export const followsWuwaBody = (joint: string): boolean =>
  joint === 'Root' || joint.startsWith('Bip001');

// A cooked condition's keys are garment kinds, but for `ownShoes`: the shoes worn are the model's
function condition(when: WuwaPartCondition): WardrobeItem['nodes'][number]['when'] {
  const { ownShoes, ...worn } = when as Record<string, boolean>;
  return { worn, sameSource: ownShoes === undefined ? undefined : { shoes: ownShoes } };
}

/** The items wardrobe model `source` brings: one for each of its garments (preset.json `garments`). */
export function wuwaWardrobeItems(
  source: string,
  garments: readonly WuwaGarment[],
): WardrobeItem[] {
  return wardrobeItems(
    source,
    garments.map((garment) => ({
      ...garment,
      nodes: garment.nodes.map((node) => ({ ...node, when: node.when && condition(node.when) })),
    })),
  );
}

/** A body type's catalog: every item of its wardrobe, before any model of it is loaded. */
export function wuwaWardrobeCatalog(index: WuwaWardrobeIndex): WardrobeEntry[] {
  return index.items.map(({ id, slot, source, occupies }) => ({ id, slot, source, occupies }));
}
