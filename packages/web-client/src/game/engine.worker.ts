// A worker of the app's pool (workers.ts): every service it can run, each loaded the first
// time it is opened here.

import { ENGINE_SERVICES } from '@ecs/core/worker/engineWorkers';
import { serve } from '@workers/serve';
import { PACK_SERVICES } from '../app/buildPackServices';
import type { AppServices } from './workers';

serve<AppServices>({
  ...ENGINE_SERVICES,
  reaction: async () => (await import('@reaction/world/service')).createReactionService(),
  ...PACK_SERVICES,
});
