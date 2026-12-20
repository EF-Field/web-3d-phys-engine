import { readJson } from '@renderer/assets/download';
import type { EquirectImage } from '@renderer/assets/hdr';
import type { HGRPAssetSet } from '../assets/assetSet';
import { hgrpCutsceneFile, type HGRPCutsceneSky } from '../formats/cutscene';
import { equirectOf } from './skyImage';

/** A sun and sky of a cutscene (HGRPCutsceneSky), its cubemap read. */
export type HGRPLoadedSky = Omit<HGRPCutsceneSky['skies'][number], 'cubemap'> & {
  readonly image: EquirectImage;
};

/** The suns and skies the cutscene `id` brings, by start; undefined for one the set has none for. */
export async function loadHGRPCutsceneSky(
  assets: HGRPAssetSet,
  id: string,
): Promise<readonly HGRPLoadedSky[] | undefined> {
  const file = assets.file(hgrpCutsceneFile(id, 'sky.json'));
  if (!file) return undefined;
  const { skies, cubemaps } = await readJson<HGRPCutsceneSky>(file);
  const images = await Promise.all(
    cubemaps.map(async ({ file: name, size }) => {
      const map = assets.file(hgrpCutsceneFile(id, name));
      if (!map) throw new Error(`[hgrp] cutscene ${id}: no ${name} in the asset set`);
      return equirectOf(await map.read(), size);
    }),
  );
  return skies.map(({ cubemap, ...sky }) => ({ ...sky, image: images[cubemap] }));
}
