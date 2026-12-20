import { transfer } from 'comlink';
import type { CapturedFrame } from '../frame/capture';
import { encodePNG } from './png';

/** Image encoding off the main thread: a service of the engine's workers. */
export interface ImageService {
  encodePNG(frame: CapturedFrame, alpha: boolean): Promise<Uint8Array>;
}

export function createImageService(): ImageService {
  return {
    async encodePNG(frame, alpha) {
      const bytes = await encodePNG(frame, alpha);
      return transfer(bytes, [bytes.buffer as ArrayBuffer]);
    },
  };
}
