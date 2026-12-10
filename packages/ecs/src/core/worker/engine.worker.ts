// A worker of the engine's pool (engineWorkers.ts): every service it can run, each loaded the
// first time it is opened here.

import { serve } from '@renderer/workers/serve';
import type { EngineServices } from './engineWorkers';

serve<EngineServices>({
  assets: async () => (await import('@renderer/assets/worker/service')).createAssetService(),
  props: async () => new (await import('../../systems/physics/props/backend')).LocalPropBackend(),
});
