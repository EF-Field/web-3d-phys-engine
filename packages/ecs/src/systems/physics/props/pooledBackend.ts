import type { ServicePool, WorkerLease } from '@renderer/workers/pool';
import type { LocalPropBackend, PropBackend } from './backend';
import type { PropInput, PropOutput } from './protocol';

/** The services a pool must offer to run the prop simulation. */
export interface PropServices {
  props: LocalPropBackend;
}

/**
 * The prop simulation on a worker leased from the engine's pool for it alone: it answers every
 * frame, so no asset job may queue in front of it.
 */
export class PooledPropBackend implements PropBackend {
  private lease: WorkerLease<LocalPropBackend> | undefined;

  constructor(private readonly workers: ServicePool<PropServices>) {}

  async init(): Promise<void> {
    const lease = await this.workers.lease('props');
    await lease.api.init();
    this.lease = lease;
  }

  run(input: PropInput): Promise<PropOutput> {
    if (!this.lease) throw new Error('PooledPropBackend used before init');
    return this.lease.api.run(input);
  }

  dispose(): void {
    const lease = this.lease;
    this.lease = undefined;
    if (lease) void lease.api.dispose().finally(() => lease.release());
  }
}
