import init from '../wasm/kernels.wasm?init';
import { KernelModule } from './module';

/**
 * A new instance of the prebuilt module (`wasm/kernels.wasm`), by Vite's own WebAssembly
 * import: fetched and compiled in a page or a worker, read from the file under Vitest.
 */
export async function loadKernels(): Promise<KernelModule> {
  return KernelModule.of(await init());
}
