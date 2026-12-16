// The asset jobs on the engine's worker pool (workers/pool): each job sent to the least busy
// worker's asset service. Inputs are transferred in, results transferred back.

import { transfer, type Remote } from 'comlink';
import type { ServicePool } from '@workers/pool';
import type { AssetJobKind, AssetJobs } from './protocol';
import type { AssetService } from './service';
import { transferablesOf } from './transfer';

/** The services a pool must offer for asset loading. */
export interface AssetServices {
  assets: AssetService;
}

export class AssetWorkers {
  // The transcoder's wasm, fetched once; each worker is handed a copy the first time it needs it
  private basisWasm: Promise<{ script: string; wasm: ArrayBuffer }> | undefined;
  private readonly basisReady = new Map<number, Promise<void>>();

  constructor(private readonly pool: ServicePool<AssetServices>) {}

  run<K extends AssetJobKind>(
    kind: K,
    input: AssetJobs[K]['input'],
  ): Promise<AssetJobs[K]['output']> {
    return this.pool.use('assets', async (api, worker) => {
      if (kind === 'ktx2' || kind === 'shards') await this.ensureBasis(api, worker);
      return (await api.run(
        kind,
        transfer(input, transferablesOf(input)),
      )) as AssetJobs[K]['output'];
    });
  }

  private ensureBasis(api: Remote<AssetService>, worker: number): Promise<void> {
    let ready = this.basisReady.get(worker);
    if (!ready) {
      this.basisWasm ??= (async () => {
        const { basisScript, basisWasmUrl } = await import('../ktx2/basisAssets');
        const wasm = await fetch(basisWasmUrl).then((response) => response.arrayBuffer());
        return { script: basisScript, wasm };
      })();
      ready = this.basisWasm.then(({ script, wasm }) => {
        const copy = wasm.slice(0);
        return api.initBasis(script, transfer(copy, [copy]));
      });
      this.basisReady.set(worker, ready);
    }
    return ready;
  }
}
