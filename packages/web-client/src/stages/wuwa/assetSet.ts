import { type AssetSet, type AssetSetOptions, openAssetSet } from '@renderer/assets/set/assetSet';
import type { WuwaAssetManifest } from './manifest';

// The page's side of the asset set (manifest.ts is shared with Node, so it imports no reader)

/** The asset set the page reads: its manifest, and each file of it by its path below the root. */
export type WuwaAssetSet = AssetSet<WuwaAssetManifest>;

/**
 * Opens the set at `manifestUrl`: loose files without a reader (dev), sealed packs with the
 * deployment's.
 */
export function openWuwaAssetSet(
  manifestUrl: string,
  options: AssetSetOptions = {},
): Promise<WuwaAssetSet> {
  return openAssetSet<WuwaAssetManifest>(manifestUrl, options);
}
