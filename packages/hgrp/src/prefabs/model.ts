import type { GLTFModel } from '@renderer/assets/GltfModel';
import type { ByteSource } from '@renderer/assets/download';
import type { GLTFDocumentEdits } from '@renderer/assets/gltfEdits';
import { forEachSkinnedMaterial } from '@renderer/assets/skinJoints';
import {
  createDefaultHGRPMaterial,
  createHGRPMaterialFromPreset,
  type HGRPCharacterFlags,
  hgrpResolveObjectFrame,
} from '../render/material';
import type { HGRPPreset } from '../formats/preset';
import { AssetLoader, type AssetLoadProgress } from '@renderer/webGPU/core/AssetLoader';

export interface HGRPModelLoad {
  model: ByteSource;
  assetId: string;
  preset: HGRPPreset;
  textures: Readonly<Record<string, ByteSource>>; // texture filename -> its bytes
  flags?: HGRPCharacterFlags;
  // Posed by clips attached afterwards (loadGLTFClips): the node hierarchy is kept even when
  // the model has no skin or animation of its own, a rigid prop whose nodes its clips move
  posed?: boolean;
  // A variant of the model, applied to its document before it is registered
  edits?: GLTFDocumentEdits;
  priority?: 'low' | 'normal' | 'high';
  onProgress?: (progress: AssetLoadProgress) => void;
}

/**
 * Load an HGRP model: the preset's textures, then the glb with materials joined from the
 * preset by material name. The preset is the material authority; glb materials without a
 * preset entry are default-filled. An asset id already loaded, or loading, is not loaded again
 * (AssetLoader.loadFamilyModel).
 */
export function loadHGRPModel(config: HGRPModelLoad): Promise<void> {
  const { preset, textures, flags = {} } = config;
  const character = preset.character;

  const filenames = new Set<string>();
  for (const material of Object.values(preset.materials)) {
    for (const filename of Object.values(material.textures)) {
      filenames.add(filename);
    }
  }
  const sources: ByteSource[] = [];
  for (const filename of filenames) {
    const texture = textures[filename];
    if (!texture) {
      console.warn(`[hgrp] preset references a missing texture file: ${filename}`);
      continue;
    }
    sources.push(texture);
  }

  const textureId = (filename: string) => textures[filename]?.id;
  return AssetLoader.loadFamilyModel({
    model: config.model,
    assetId: config.assetId,
    textures: sources,
    posed: config.posed,
    edits: config.edits,
    priority: config.priority,
    onProgress: config.onProgress,
    resolveMaterial: async ({ name: materialName }) => {
      const presetMaterial = preset.materials[materialName];
      if (!presetMaterial) {
        console.warn(`[hgrp] glb material has no preset entry, default-filling: ${materialName}`);
        return createDefaultHGRPMaterial(character, materialName);
      }
      return createHGRPMaterialFromPreset(
        character,
        materialName,
        presetMaterial,
        textureId,
        flags,
      );
    },
    finish: (model) => resolveObjectFrames(model, preset.headJoint),
  });
}

// Materials that shade in a joint's frame (the face shader, in the head's) learn their joint
// from the skin they are drawn with.
function resolveObjectFrames(model: GLTFModel, headJoint: string | undefined): void {
  forEachSkinnedMaterial(
    model,
    (material) => (material.materialType === 'hgrp' ? material : undefined),
    (material, jointNames) => hgrpResolveObjectFrame(material, jointNames, headJoint),
  );
}
