import type { ServicePool } from '@workers/pool';
import type { CapturedFrame } from '../frame/capture';
import type { ImageService } from './service';

/** The image encoding of a pool whose workers serve `images`. */
export class ImageWorkers {
  constructor(private readonly pool: ServicePool<{ images: ImageService }>) {}

  /**
   * The frame as a PNG file, encoded on the least busy worker. The frame is copied to it, so
   * the caller keeps its pixels.
   */
  async encodePNG(frame: CapturedFrame, alpha: boolean): Promise<Uint8Array> {
    return this.pool.use('images', (api) => api.encodePNG(frame, alpha));
  }
}
