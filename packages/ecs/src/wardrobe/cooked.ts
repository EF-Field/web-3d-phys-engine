/**
 * A wardrobe as a cook writes it, whatever game its models are of: a model's garments, each an
 * item of one slot, and the catalog of everything that can be worn on one rig. Bitmaps and
 * tables are base64 in the files; here they become the arrays outfit.ts reads.
 */
import type { WardrobeCondition, WardrobeEntry, WardrobeItem, WardrobeStance } from './outfit';

export interface CookedGarmentNode {
  node: string;
  when?: WardrobeCondition;
  // For each triangle of the node the body triangle under it, little-endian uint16 (0xffff: none)
  bodyTriangles?: string;
}

/** A garment of a model: what is worn in the slot of its id. */
export interface CookedGarment {
  id: string;
  nodes: readonly CookedGarmentNode[];
  // A bit for each triangle of the body it is worn on, low bit first
  hides?: string;
  // What it covers only together with other garments: as `hides`, while the condition holds
  hidesWith?: readonly { when: WardrobeCondition; hides: string }[];
  // A bit for each triangle of the body: the skin it bares where the body has a plain layer
  bares?: string;
  // Regions of the body it draws for itself
  replaces?: readonly string[];
  // The other slots it fills (WardrobeEntry.occupies)
  occupies?: readonly string[];
  stance?: WardrobeStance;
  // It is body in the place of what it hides (WardrobeItem.body)
  body?: boolean;
  // The body's plain layers it is worn in the place of (WardrobeItem.sheds)
  sheds?: readonly string[];
  // It brings the neck that joins it to the body (WardrobeItem.neck)
  neck?: boolean;
  // What it takes of other sources' nodes (WardrobeItem.takes): by source and node the node's
  // triangle count and a bit for each
  takes?: Readonly<Record<string, Readonly<Record<string, { triangles: number; bits: string }>>>>;
}

/** Everything that can be worn on one rig: the models items come from and the items. */
export interface CookedWardrobeIndex {
  schemaVersion: number;
  sources: readonly { id: string }[];
  items: readonly WardrobeEntry[];
}

/** The id of the item of `slot` that model `source` brings. */
export const wardrobeItemId = (source: string, slot: string) => `${source}/${slot}`;

function bytes(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

/** The items model `source` brings: one for each of its garments. */
export function wardrobeItems(source: string, garments: readonly CookedGarment[]): WardrobeItem[] {
  return garments.map(
    ({ id: slot, nodes, hides, hidesWith, bares, replaces, stance, body, neck, sheds, takes }) => ({
      id: wardrobeItemId(source, slot),
      slot,
      source,
      nodes: nodes.map(({ node, when, bodyTriangles }) => {
        const table = bodyTriangles === undefined ? undefined : bytes(bodyTriangles);
        return {
          node,
          when,
          under: table && new Uint16Array(table.buffer, 0, table.length >> 1),
        };
      }),
      hides: hides === undefined ? undefined : bytes(hides),
      hidesWith: hidesWith?.map(({ when, hides: covered }) => ({
        when,
        hides: bytes(covered),
      })),
      bares: bares === undefined ? undefined : bytes(bares),
      replaces,
      stance,
      body,
      neck,
      sheds,
      takes:
        takes &&
        Object.fromEntries(
          Object.entries(takes).map(([from, nodes]) => [
            from,
            Object.fromEntries(
              Object.entries(nodes).map(([node, { triangles, bits }]) => [
                node,
                { count: triangles, bits: bytes(bits) },
              ]),
            ),
          ]),
        ),
    }),
  );
}
