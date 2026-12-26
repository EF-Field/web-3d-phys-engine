// One published HGRP asset set: the engine's asset set (@renderer/assets/set) over the HGRP
// manifest, with what the set's readers ask of it beyond a file by its path: the files of a kind
// and the effect library's files.
import type { ByteSource } from '@renderer/assets/download';
import {
  type AssetSet,
  type AssetSetOptions,
  assetSet,
  openAssetSet,
} from '@renderer/assets/set/assetSet';
import type { PackReader } from '@renderer/assets/set/pack';
import type { VfxLibrarySource } from './vfxLibrary';
import { type HGRPAssetKind, type HGRPAssetManifest, hgrpAssetKind } from './manifest';

export interface HGRPAssetSet extends AssetSet<HGRPAssetManifest> {
  /** The files of a kind, path -> source, in manifest order; `folder` narrows to one folder. */
  filesOf(kind: HGRPAssetKind, folder?: string): Map<string, ByteSource>;
  /** The effect library's files (`_vfx/`), for renderer's createVfxLibrary. */
  vfxSource(): VfxLibrarySource;
}

const VFX_ROOT = '_vfx/';

export async function openHGRPAssetSet(
  manifestUrl: string,
  options: AssetSetOptions = {},
): Promise<HGRPAssetSet> {
  return hgrpAssetSetOf(await openAssetSet<HGRPAssetManifest>(manifestUrl, options));
}

export function hgrpAssetSet(
  manifest: HGRPAssetManifest,
  manifestUrl: string,
  options: { fetchFn?: typeof fetch; packReader?: PackReader } = {},
): HGRPAssetSet {
  return hgrpAssetSetOf(assetSet(manifest, manifestUrl, options));
}

function hgrpAssetSetOf(set: AssetSet<HGRPAssetManifest>): HGRPAssetSet {
  const paths = Object.keys(set.manifest.files);
  const byKind = new Map<HGRPAssetKind, Map<string, ByteSource>>();
  for (const path of paths) {
    const kind = hgrpAssetKind(path);
    if (!kind) continue;
    const ofKind = byKind.get(kind) ?? new Map<string, ByteSource>();
    ofKind.set(path, set.file(path)!);
    byKind.set(kind, ofKind);
  }
  // The engine's set holds no `this`: its members are taken as they are
  return {
    ...set,
    filesOf(kind, folder) {
      const ofKind = byKind.get(kind) ?? new Map<string, ByteSource>();
      if (folder === undefined) return new Map(ofKind);
      const prefix = `${folder}/`;
      return new Map([...ofKind].filter(([path]) => path.startsWith(prefix)));
    },
    vfxSource: () => ({
      file: (path, reader) => set.file(VFX_ROOT + path, reader),
      paths: () =>
        paths.flatMap((path) => (path.startsWith(VFX_ROOT) ? [path.slice(VFX_ROOT.length)] : [])),
    }),
  };
}
