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
 * once every effect asked for has landed or failed. Switched off, it reads nothing: every load
 * answers undefined, and what asked draws without the effect.
 */
export class HGRPEffects {
  readonly library: VfxLibrary;
  /** Whether effects are drawn; applyHGRPEffects brings a loaded character in line. */
  enabled = true;
  private readonly pending = new Set<Promise<void>>();

  constructor(assets: HGRPAssetSet) {
    this.library = createVfxLibrary(assets.vfxSource());
  }

  /** A cooked effect by name, for `reader` (HGRPAssetSet.file); undefined while effects are off. */
  load(name: string, reader?: string): Promise<LoadedVfxEffect | undefined> {
    return this.whileEnabled(() => loadVfxEffect(this.library, name, reader));
  }

  /** A cooked entity render VFX by name, for `reader`; undefined while effects are off. */
  loadEntity(name: string, reader?: string): Promise<LoadedEntityVfx | undefined> {
    return this.whileEnabled(() => loadEntityVfx(this.library, name, reader));
  }

  // One that lands after effects were switched off is not handed on
  private async whileEnabled<T>(load: () => Promise<T>): Promise<T | undefined> {
    if (!this.enabled) return undefined;
    const loaded = await this.track(load());
    return this.enabled ? loaded : undefined;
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
