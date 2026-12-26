import { decodeRadianceHDR, type EquirectImage } from '@renderer/assets/hdr';
import { sceneEnvironment } from '@renderer/webGPU/renderer/sceneEnvironment';
import type { Text } from '../../ui/i18n/text';

// The environments the stage offers, each a Poly Haven HDRI under VITE_HGRP_HDRI_BASE. The
// game's character cubemap and probe come from the scene the character stands in; these stand
// in for a few kinds of scene, so how much of a look is the environment can be seen by
// switching. The outdoor ones are picked to resemble the in-game reference shots (task 11 L1).
export const HGRP_HDRIS = [
  { id: 'studio', label: { en: 'Studio', zh: '摄影棚' }, file: 'studio_small_09_1k.hdr' },
  { id: 'misty-forest', label: { en: 'Misty forest', zh: '雾林' }, file: 'misty_pines_1k.hdr' },
  {
    id: 'overcast-meadow',
    label: { en: 'Overcast meadow', zh: '阴天草地' },
    file: 'meadow_2_1k.hdr',
  },
  {
    id: 'industrial-dusk',
    label: { en: 'Industrial dusk', zh: '工业区黄昏' },
    file: 'industrial_sunset_puresky_1k.hdr',
  },
] as const satisfies readonly { id: string; label: Text; file: string }[];

export type HGRPHdriId = (typeof HGRP_HDRIS)[number]['id'];

export const hgrpEnvironment = {
  hdri: 'studio' as HGRPHdriId,
  // The id whose image is in flight, so a newer selection wins over a slower earlier fetch
  loading: undefined as HGRPHdriId | undefined,
  // The look shows its environment as the sky (a studio's HDRI is a light source, not a view)
  sky: false,
  // The set on stage is open to the sky; indoors, or on the bare stage floor, nothing is
  openAir: false,
  // It ends in mid-air, with no ground of the environment's to see beyond its edge
  floating: false,
};

/** The sky is drawn where the look has one and the set is open to it. */
export function setHGRPSky(change: { sky?: boolean; openAir?: boolean; floating?: boolean }): void {
  Object.assign(hgrpEnvironment, change);
  sceneEnvironment.background = hgrpEnvironment.sky && hgrpEnvironment.openAir;
  sceneEnvironment.endlessHorizon = hgrpEnvironment.floating;
}

const decoded = new Map<HGRPHdriId, Promise<EquirectImage>>();

function fetchHdri(id: HGRPHdriId): Promise<EquirectImage> {
  let image = decoded.get(id);
  if (!image) {
    const entry = HGRP_HDRIS.find((hdri) => hdri.id === id)!;
    const url = `${import.meta.env.VITE_HGRP_HDRI_BASE}/${entry.file}`;
    image = fetch(url).then(async (response) => {
      if (!response.ok) {
        throw new Error(`${url}: ${response.status} ${response.statusText}`);
      }
      return decodeRadianceHDR(await response.arrayBuffer());
    });
    // A failed fetch is not cached: selecting the environment again retries it
    image.catch(() => decoded.delete(id));
    decoded.set(id, image);
  }
  return image;
}

/**
 * Selects an HDRI and puts it into the scene environment once decoded. Until then the previous
 * image (or, on first load, the procedural sky) stays; a failed fetch leaves it there.
 */
export async function selectHGRPEnvironment(id: HGRPHdriId): Promise<void> {
  hgrpEnvironment.hdri = id;
  hgrpEnvironment.loading = id;
  try {
    const image = await fetchHdri(id);
    if (hgrpEnvironment.hdri === id) {
      sceneEnvironment.hdri = image;
    }
  } catch (error) {
    console.warn(`[hgrp] environment HDRI ${id} not loaded`, error);
  } finally {
    if (hgrpEnvironment.loading === id) {
      hgrpEnvironment.loading = undefined;
    }
  }
}
