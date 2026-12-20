import type { GLTFModel, GLTFPrimitiveMaterial } from '@renderer/assets/GltfModel';
import { type ByteSource, readJson } from '@renderer/assets/download';
import { AssetLoader, type AssetLoadProgress } from '@renderer/webGPU/core/AssetLoader';
import { type WuwaPreset, WUWA_PRESET_VERSION } from '../formats/preset';
import {
  createWuwaMaterial,
  type WuwaMaterialDescriptor,
  wuwaResolveObjectFrame,
  wuwaSampledTextures,
} from '../render/material/descriptor';

export interface WuwaModelLoad {
  assetId: string;
  model: ByteSource;
  // The model's preset.json
  preset: ByteSource;
  // A file of the set by its path below the set's root, as preset.json names it; undefined
  // when the set does not publish it
  file: (path: string) => ByteSource | undefined;
  priority?: 'low' | 'normal' | 'high';
  onProgress?: (progress: AssetLoadProgress) => void;
}

/** A character's preset.json, refused when it is not the contract version the family reads. */
export async function readWuwaPreset(source: ByteSource): Promise<WuwaPreset> {
  const preset = await readJson<WuwaPreset>(source);
  if (preset.schemaVersion !== WUWA_PRESET_VERSION) {
    throw new Error(
      `[wuwa] ${source.id}: preset.json schemaVersion ${preset.schemaVersion}, the family reads ${WUWA_PRESET_VERSION}`,
    );
  }
  return preset;
}

/**
 * Load a wuwa character: its preset, the textures the family samples, then the glb with each glb
 * material (named after its section's main slot) built from the preset. An asset id already
 * loaded, or loading, is not loaded again (AssetLoader.loadFamilyModel). Resolves with the
 * preset, which the character's material swaps are built from.
 */
export async function loadWuwaModel(config: WuwaModelLoad): Promise<WuwaPreset> {
  const preset = await readWuwaPreset(config.preset);
  const textures = new Map<string, ByteSource>();
  for (const path of wuwaSampledTextures(preset)) {
    const source = config.file(path);
    if (source) textures.set(path, source);
  }
  await AssetLoader.loadFamilyModel({
    model: config.model,
    assetId: config.assetId,
    textures: [...textures.values()],
    priority: config.priority,
    onProgress: config.onProgress,
    resolveMaterial: async ({ name }) =>
      createWuwaMaterial(preset, name, (path) => textures.get(path)?.id),
    finish: (model) => resolveWuwaObjectFrames(model, preset.headJoint),
  });
  return preset;
}

const ownMaterial = (material: GLTFPrimitiveMaterial) =>
  material.materialType === 'wuwa' ? material : undefined;

/**
 * The face and eye shade in the head's frame, which they learn from the skin they are drawn
 * with. `materialOf` picks the material of a primitive to resolve (by default its own).
 */
export function resolveWuwaObjectFrames(
  model: GLTFModel,
  headJoint: string | undefined,
  materialOf: (material: GLTFPrimitiveMaterial) => WuwaMaterialDescriptor | undefined = ownMaterial,
): void {
  const { skins, nodes } = model;
  if (!skins || !nodes) return;
  for (const instance of model.instances) {
    if (instance.skinIndex === undefined) continue;
    const jointNames = skins[instance.skinIndex].joints.map((node) => nodes[node].name);
    for (const primitive of model.meshes[instance.meshIndex].primitives) {
      const material = materialOf(primitive.material);
      if (material) wuwaResolveObjectFrame(material, jointNames, headJoint);
    }
  }
}
