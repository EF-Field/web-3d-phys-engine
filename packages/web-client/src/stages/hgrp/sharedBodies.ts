import { hgrpBaseBodies } from '@hgrp/assets/sources';
import {
  HGRP_WARDROBE_COOK,
  HGRP_WARDROBE_SCHEMA,
  type HGRPWardrobeBody,
  type HGRPWardrobeIndex,
  hgrpWardrobeIndexPath,
} from '@hgrp/formats/wardrobe';
import { chosenHGRPBodyPart } from './bodyParts';
import { hgrpContent } from './characters';

/** The base body of a build and which of its pieces can be another's, as the asset set has it. */
export interface HGRPSharedBody {
  id: string;
  slots: {
    slot: string;
    // The item in this piece's place where nobody has chosen
    standard: string;
    items: { id: string; source: string }[];
  }[];
}

// A source bound to a single character by its exporter: in the catalog of that one's rig, but
// nothing the others of the build can wear
const FITTED = /^[^_]+_fitted_/;

/** The base bodies of the set, each with the parts of its own build, whoever is on stage. */
export function readHGRPSharedBodies(): Promise<HGRPSharedBody[]> {
  const { assets } = hgrpContent();
  const read = <T extends { schemaVersion: number }>(path: string) =>
    assets.json<T>(path, HGRP_WARDROBE_SCHEMA, HGRP_WARDROBE_COOK);
  return Promise.all(
    hgrpBaseBodies(assets).map(async (id) => {
      // The body stands as a character too, whose rig is one of its build
      const { rig } = await read<HGRPWardrobeBody>(`${id}/wardrobe.json`);
      const { base, items } = await read<HGRPWardrobeIndex>(hgrpWardrobeIndexPath(rig));
      return {
        id,
        slots: Object.entries(base?.parts ?? {}).map(([slot, standard]) => ({
          slot,
          standard,
          items: items
            .filter((item) => item.slot === slot && !FITTED.test(item.source))
            .map(({ id: item, source }) => ({ id: item, source })),
        })),
      };
    }),
  );
}

/** The item in the place of a piece of the body, '' where it is the body's own. */
export const hgrpBodyPart = (
  body: HGRPSharedBody,
  { slot, standard }: HGRPSharedBody['slots'][number],
): string => chosenHGRPBodyPart(body.id, slot) ?? standard;
