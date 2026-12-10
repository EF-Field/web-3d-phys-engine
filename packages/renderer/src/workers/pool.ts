import { releaseProxy, type Remote, wrap } from 'comlink';
import type { ServiceHost } from './serve';

/** A worker taken out of the pool for one service alone, until released. */
export interface WorkerLease<T> {
  readonly api: Remote<T>;
  release(): void;
}

/** What uses the pool's shared work (`use`) or takes a worker of it (`lease`) sees of it. */
export interface ServicePool<S> {
  use<K extends keyof S, T>(
    service: K,
    job: (api: Remote<S[K]>, worker: number) => Promise<T>,
  ): Promise<T>;
  lease<K extends keyof S>(service: K): Promise<WorkerLease<S[K]>>;
}

interface Slot<S> {
  worker: Worker | undefined;
  host: Remote<ServiceHost> | undefined;
  inFlight: number;
  leased: boolean;
  // The shared services opened on this worker
  opened: Map<keyof S, Promise<Remote<unknown>>>;
}

/**
 * One set of workers for every service the engine runs off the main thread (each worker serves
 * them all, `serve`). Shared work (`use`) goes to the worker with the fewest jobs in flight among
 * those not leased; a stateful service that must answer in time takes a worker for itself
 * (`lease`), so no shared job ever queues in front of it. At least one worker always stays for
 * the shared work. Workers start on first use; `dispose` ends them all.
 */
export class WorkerPool<S extends object> implements ServicePool<S> {
  private readonly slots: Slot<S>[];

  constructor(
    private readonly make: () => Worker,
    size: number,
  ) {
    this.slots = Array.from({ length: Math.max(2, size) }, () => ({
      worker: undefined,
      host: undefined,
      inFlight: 0,
      leased: false,
      opened: new Map(),
    }));
  }

  async use<K extends keyof S, T>(
    service: K,
    job: (api: Remote<S[K]>, worker: number) => Promise<T>,
  ): Promise<T> {
    const index = this.leastBusy();
    const slot = this.slots[index];
    slot.inFlight++;
    try {
      let api = slot.opened.get(service);
      if (!api) {
        api = this.hostOf(slot).open(String(service)) as Promise<Remote<unknown>>;
        slot.opened.set(service, api);
      }
      return await job((await api) as Remote<S[K]>, index);
    } finally {
      slot.inFlight--;
    }
  }

  async lease<K extends keyof S>(service: K): Promise<WorkerLease<S[K]>> {
    if (this.slots.filter((slot) => !slot.leased).length < 2) {
      throw new Error(`WorkerPool: no worker to lease for ${String(service)}`);
    }
    const slot = this.slots[this.leastBusy()];
    slot.leased = true;
    const api = (await this.hostOf(slot).open(String(service))) as unknown as Remote<S[K]>;
    return {
      api,
      release: () => {
        api[releaseProxy]();
        slot.leased = false;
      },
    };
  }

  dispose(): void {
    for (const slot of this.slots) {
      slot.worker?.terminate();
      slot.worker = undefined;
      slot.host = undefined;
      slot.opened.clear();
      slot.leased = false;
    }
  }

  // The unleased worker with the fewest jobs in flight, preferring one already started
  private leastBusy(): number {
    let best = -1;
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      if (slot.leased) continue;
      if (best < 0) {
        best = i;
        continue;
      }
      const chosen = this.slots[best];
      if (
        slot.inFlight < chosen.inFlight ||
        (slot.inFlight === chosen.inFlight && slot.worker && !chosen.worker)
      ) {
        best = i;
      }
    }
    return best;
  }

  private hostOf(slot: Slot<S>): Remote<ServiceHost> {
    if (!slot.host) {
      slot.worker = this.make();
      slot.host = wrap<ServiceHost>(slot.worker);
    }
    return slot.host;
  }
}
