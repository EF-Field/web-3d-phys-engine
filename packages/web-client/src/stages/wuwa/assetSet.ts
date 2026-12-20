import { type HGRPAssetSet, openHGRPAssetSet } from '@hgrp/assets/assetSet';
import type { ByteSource } from '@renderer/assets/download';
import type { WuwaAssetManifest } from './manifest';

// The page's side of the asset set (manifest.ts is shared with Node, so it imports no reader)

/** The asset set the page reads: its manifest, and each file of it by its path below the root. */
export interface WuwaAssetSet {
  readonly manifest: WuwaAssetManifest;
  /** A file by its path below the set's root (`_textures/...`, as a preset.json names it). */
  file(path: string): ByteSource | undefined;
  /** Every URL the set is served from, the manifest's first (the page's asset cache keeps these). */
  urls(): string[];
}

/**
 * Opens the set at `manifestUrl`: loose files without a key (dev), sealed packs with the
 * deployment's key.
 */
export async function openWuwaAssetSet(
  manifestUrl: string,
  { key, fetchFn }: { key?: string; fetchFn?: typeof fetch } = {},
): Promise<WuwaAssetSet> {
  // The HGRP reader opens any manifest of its shape; the wuwa one has no clip indexes, which the
  // reader does not read
  const set: HGRPAssetSet = await openHGRPAssetSet(manifestUrl, { key, fetchFn });
  return {
    manifest: set.manifest as unknown as WuwaAssetManifest,
    file: (path) => set.file(path),
    urls: () => set.urls(),
  };
}
