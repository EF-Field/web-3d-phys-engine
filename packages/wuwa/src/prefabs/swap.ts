import type { GLTFModel } from '@renderer/assets/GltfModel';
import type { ByteSource } from '@renderer/assets/download';
import { AssetLoader } from '@renderer/webGPU/core/AssetLoader';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import type { WuwaMaterialSwap, WuwaPreset } from '../formats/preset';
import {
  createWuwaMaterial,
  type WuwaMaterialDescriptor,
  wuwaMaterialKey,
  wuwaSampledTextures,
} from '../render/material/descriptor';
import { wuwaSwappedPreset } from '../render/material/swap';
import { resolveWuwaObjectFrames } from './model';

export interface WuwaSwapLoad {
  // The loaded character model the swap is for
  assetId: string;
  preset: WuwaPreset;
  swap: WuwaMaterialSwap;
  // A file of the set by its path below the set's root, as for loadWuwaModel
  file: (path: string) => ByteSource | undefined;
  priority?: 'low' | 'normal' | 'high';
}

/** The materials a character draws while a swap holds. */
export interface WuwaSwapMaterials {
  // The asset material's materialKey -> the material drawn in its place
  materials: ReadonlyMap<string, WuwaMaterialDescriptor>;
  // Slots of the swap left as they are, and why
  skipped: readonly { slot: string; reason: string }[];
  // The swap's textures are no longer needed once it is reverted
  release(): void;
}

/**
 * The materials of `swap` on a loaded character: the textures its materials sample, loaded (and
 * held until `release`), then every changed slot's material built as loadWuwaModel builds it,
 * under a key of the swap's own.
 */
export async function loadWuwaSwap(config: WuwaSwapLoad): Promise<WuwaSwapMaterials> {
  const { assetId, swap } = config;
  const model = AssetLoader.getAssetData<'gltf'>(assetId) as GLTFModel | undefined;
  if (!model) throw new Error(`[wuwa] ${assetId} is not a loaded model`);
  const { preset, changed, skipped } = wuwaSwappedPreset(config.preset, swap);
  const textures = new Map<string, ByteSource>();
  for (const path of wuwaSampledTextures(preset)) {
    const source = config.file(path);
    if (source) textures.set(path, source);
  }
  const held = [...textures.values()].map(({ id }) => id);
  for (const id of held) assetRegistry.acquire(id);
  const release = () => {
    for (const id of held) assetRegistry.release(id);
  };
  try {
    await Promise.all(
      [...textures.values()].map((source) =>
        AssetLoader.loadTexture(source, source.id, config.priority),
      ),
    );
  } catch (error) {
    release();
    throw error;
  }
  const bySlot = new Map(
    changed.map((slot) => [
      slot,
      createWuwaMaterial(preset, slot, (path) => textures.get(path)?.id, swap.controller),
    ]),
  );
  resolveWuwaObjectFrames(model, preset.headJoint, (material) =>
    material.materialType === 'wuwa' ? bySlot.get(material.materialName) : undefined,
  );
  const materials = new Map(
    [...bySlot].map(([slot, material]) => [wuwaMaterialKey(preset.character, slot), material]),
  );
  return { materials, skipped, release };
}
