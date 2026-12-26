import { packReaderOf, type PackReaderLoader } from '@renderer/assets/set/pack';
import type { PackSourcePool } from './buildPackServices';

/**
 * The reader this build opens its sealed packs with: with the pack key, the built-in reader; with
 * none, the set is served as loose files. A build that ships its own reader puts it here and
 * reads through the app workers' `packSource` service.
 */
export function buildPackSource(
  key: string | undefined,
  _workers: PackSourcePool,
): PackReaderLoader | undefined {
  return packReaderOf({ key });
}
