import type { ServicePool } from '@workers/pool';
import type { ServiceFactories } from '@workers/serve';

/** What an app worker opens sealed bytes with: one blob at a time, the blob given away. */
export interface PackSourceService {
  unseal(sealed: Uint8Array): Promise<Uint8Array>;
}

/** The app's worker pool as a reader uses it. */
export type PackSourcePool = ServicePool<{ packSource: PackSourceService }>;

/**
 * The worker-side half of a build's reader: a build that ships its own reader puts it here. A
 * build with the built-in reader opens its packs on the main thread and serves nothing.
 */
export const PACK_SERVICES: ServiceFactories<{ packSource: PackSourceService }> = {
  packSource: async () => ({
    unseal: async () => {
      throw new Error('[asset set] this build has no pack source worker');
    },
  }),
};
