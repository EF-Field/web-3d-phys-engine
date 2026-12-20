import {
  createVfxLibrary,
  type LoadedEntityVfx,
  loadEntityVfx,
  type LoadedVfxEffect,
  loadVfxEffect,
  type VfxLibrary,
} from './assets/vfxLibrary';
import type { HGRPAssetSet } from './assets/assetSet';

/**
 * The asset set's effect library, and the loads from it in flight: a picture is only settled
 * once every effect asked for has landed or failed.
 */
export class HGRPEffects {
  readonly library: VfxLibrary;
  private readonly pending = new Set<Promise<void>>();

  constructor(assets: HGRPAssetSet) {
    this.library = createVfxLibrary(assets.vfxSource());
  }

  /** A cooked effect by name, for `reader` (HGRPAssetSet.file). */
  load(name: string, reader?: string): Promise<LoadedVfxEffect> {
    return this.track(loadVfxEffect(this.library, name, reader));
  }

  /** A cooked entity render VFX by name, for `reader`. */
  loadEntity(name: string, reader?: string): Promise<LoadedEntityVfx> {
    return this.track(loadEntityVfx(this.library, name, reader));
  }

  /** Counts `load` among the loads in flight until it settles, failed or not. */
  track<T>(load: Promise<T>): Promise<T> {
    const settled = load.then(
      () => undefined,
      () => undefined,
    );
    this.pending.add(settled);
    void settled.finally(() => this.pending.delete(settled));
    return load;
  }

  /** Resolves once no load is in flight, including the ones started while waiting. */
  async settled(): Promise<void> {
    while (this.pending.size > 0) await Promise.all(this.pending);
  }
}
