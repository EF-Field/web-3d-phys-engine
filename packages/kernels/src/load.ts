import { KernelModule } from './module';
import { PREBUILT } from './prebuilt';

/**
 * An instance of the prebuilt module. Its bytes travel in the script that imports this, so a
 * worker, a page and a test load it alike, with no file of its own to fetch.
 */
export async function loadKernels(): Promise<KernelModule> {
  return KernelModule.instantiate(Uint8Array.from(atob(PREBUILT), (c) => c.charCodeAt(0)));
}
