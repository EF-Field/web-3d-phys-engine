import type { ByteSource } from '@renderer/assets/download';
import type { HGRPAssetSet } from '../assets/assetSet';
import { HGRP_NPC_LIBRARY_SCHEMA_VERSION, type HGRPNpcLibraryFile } from '../formats/npcs';
import type { HGRPLibraryModel } from './libraryModel';

const INDEX = '_npcs/index.json';

/** The people nobody plays (`_npcs/`, formats/npcs.ts). */
export interface HGRPNpcLibrary {
  /** What npc `id` is loaded from; undefined for one the library lacks. */
  source(id: string): HGRPLibraryModel | undefined;
}

/** The set's npcs; undefined when the set has none. */
export async function openHGRPNpcLibrary(
  assets: HGRPAssetSet,
): Promise<HGRPNpcLibrary | undefined> {
  if (!assets.file(INDEX)) return undefined;
  const { npcs } = await assets.json<HGRPNpcLibraryFile>(
    INDEX,
    HGRP_NPC_LIBRARY_SCHEMA_VERSION,
    'hgrp-cook convert --npcs-only',
  );
  const textures: Record<string, ByteSource> = {};
  for (const [path, source] of assets.filesOf('npcTexture')) {
    textures[path.split('/').pop()!] = source;
  }
  const fileOf = (path: string): ByteSource => {
    const source = assets.file(`_npcs/${path}`);
    if (!source) throw new Error(`[hgrp] _npcs/${path} is not in the asset set`);
    return source;
  };
  return {
    source(id) {
      const row = npcs[id];
      return (
        row && {
          id,
          assetId: `_npcs/${id}`,
          model: fileOf(row.model),
          preset: fileOf(row.preset),
          clips: [],
          textures,
        }
      );
    },
  };
}
