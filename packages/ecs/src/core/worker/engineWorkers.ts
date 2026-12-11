import type { AssetService } from '@renderer/assets/worker/service';
import { WorkerPool } from '@renderer/workers/pool';
import type { LocalPropBackend } from '../../systems/physics/props/backend';
import EngineWorker from './engine.worker.ts?worker';

/** Every service a worker of the engine's pool runs. */
export interface EngineServices {
  assets: AssetService;
  props: LocalPropBackend;
}

/**
 * The engine's one set of workers: asset decoding shares them, the prop simulation leases one.
 * Half the cores, two to four of them; the owner disposes it.
 */
export function createEngineWorkers(): WorkerPool<EngineServices> {
  const cores = navigator.hardwareConcurrency ?? 4;
  return new WorkerPool<EngineServices>(
    () => new EngineWorker(),
    Math.max(2, Math.min(4, Math.floor(cores / 2))),
  );
}
