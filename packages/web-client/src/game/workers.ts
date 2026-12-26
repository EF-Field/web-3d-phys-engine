import { createEngineWorkers, type EngineServices } from '@ecs/core/worker/engineWorkers';
import type { ReactionServices } from '@reaction/world/service';
import type { WorkerPool } from '@workers/pool';
import type { PackSourceService } from '../app/buildPackServices';
import EngineWorker from './engine.worker.ts?worker';

/** Every service a worker of the app's pool runs: the engine's, the reactions and the reader's. */
export type AppServices = EngineServices & ReactionServices & { packSource: PackSourceService };

/** The app's one set of workers; the owner disposes it. */
export function createAppWorkers(): WorkerPool<AppServices> {
  return createEngineWorkers<AppServices>(() => new EngineWorker());
}
