import { type HGRPAssetSet, openHGRPAssetSet } from '@hgrp/assets/assetSet';
import { buildPackSource } from './buildPackSource';
import type { PackSourcePool } from './buildPackServices';
import { publishedFetch } from './publishedFetch';

/** The asset set this build is pointed at (`VITE_HGRP_MANIFEST`, `VITE_HGRP_KEY`). */
export function openBuildHGRPAssets(workers: PackSourcePool): Promise<HGRPAssetSet> {
  return openHGRPAssetSet(new URL(import.meta.env.VITE_HGRP_MANIFEST, window.location.href).href, {
    fetchFn: publishedFetch,
    readerLoader: buildPackSource(import.meta.env.VITE_HGRP_KEY, workers),
  });
}
