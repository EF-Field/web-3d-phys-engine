import type { AssetService } from '@renderer/assets/worker/service';
import type { ImageService } from '@renderer/capture/service';
import { WorkerPool } from '@workers/pool';
import type { ServiceFactories } from '@workers/serve';
import type { LocalPropBackend } from '../../systems/physics/props/backend';

/** The services of the engine's own a worker of its pool runs. */
export interface EngineServices {
  assets: AssetService;
  props: LocalPropBackend;
  images: ImageService;
}

/**
 * How a worker makes the engine's services, each loaded the first time it is opened there. The
 * worker's entry (the app's: a package above the engine may add services of its own) serves
 * them.
 */
export const ENGINE_SERVICES: ServiceFactories<EngineServices> = {
  assets: async () => (await import('@renderer/assets/worker/service')).createAssetService(),
  props: async () => new (await import('../../systems/physics/props/backend')).LocalPropBackend(),
  images: async () => (await import('@renderer/capture/service')).createImageService(),
};

/**
 * The engine's one set of workers, each made by `make` from the app's worker entry: asset
 * decoding and image encoding share them, a service that answers every frame (the prop simulation, the
 * reactions) leases one. Half the cores, three to four of them: two leased leave one for the
 * shared work. The owner disposes it.
 */
export function createEngineWorkers<S extends EngineServices>(make: () => Worker): WorkerPool<S> {
  const cores = navigator.hardwareConcurrency ?? 4;
  return new WorkerPool<S>(make, Math.max(3, Math.min(4, Math.floor(cores / 2))));
}
