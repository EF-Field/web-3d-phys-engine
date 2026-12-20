import { attachHumanoidRig } from '@animation/humanoid/binding';
import { WeatherExposureComponent } from '@ecs/components/environment/WeatherExposureComponent';
import { Mesh3DComponent } from '@ecs/components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { AnimGraphComponent } from '@ecs/components/rendering/AnimGraphComponent';
import { ModelBoundsComponent } from '@ecs/components/rendering/ModelBoundsComponent';
import { MeshRenderComponent } from '@ecs/components/rendering/render/MeshRenderComponent';
import { SkeletonComponent } from '@ecs/components/rendering/SkeletonComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { type ByteSource, readJson } from '@renderer/assets/download';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { modelBounds } from '@renderer/assets/modelBounds';
import { AssetLoader, type AssetLoadProgress } from '@renderer/webGPU/core/AssetLoader';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import type { HGRPPreset } from '../formats/preset';
import type { HGRPLoadProgress } from './character';
import { loadHGRPModel } from './model';

/** A model of one of the set's libraries (enemies, npcs): on a skeleton of its own, no character's. */
export interface HGRPLibraryModel {
  id: string;
  assetId: string;
  model: ByteSource;
  preset: ByteSource;
  // One with humanoid clips: what their body is solved against
  avatar?: { file: ByteSource; binding: ByteSource };
  clips: { name: string; source: ByteSource }[];
  textures: Readonly<Record<string, ByteSource>>;
}

/**
 * Loads a library model with its clips and puts it in the world, hidden and standing at the origin.
 * `onProgress` hears nothing when the model is loaded already, or another call is loading it.
 */
export async function loadHGRPLibraryModel(
  world: World,
  source: HGRPLibraryModel,
  onProgress?: (progress: HGRPLoadProgress) => void,
): Promise<Entity> {
  const { assetId } = source;
  let downloaded: AssetLoadProgress | undefined;
  await loadHGRPModel({
    model: source.model,
    assetId,
    preset: await readJson<HGRPPreset>(source.preset),
    textures: source.textures,
    flags: {},
    onProgress: (progress) => {
      downloaded = progress;
      onProgress?.(progress);
    },
  });
  if (downloaded) onProgress?.({ ...downloaded, phase: 'setup' });
  const model = assetRegistry.getAssetDescriptor<'gltf'>(assetId)?.rawData as GLTFModel | undefined;
  if (!model) throw new Error(`[hgrp] ${assetId} loaded but is not in the asset registry`);
  if (source.avatar && !model.humanoid) {
    const { file, binding } = source.avatar;
    attachHumanoidRig(model, await readJson(file), await readJson(binding));
  }
  if (source.clips.length > 0) await AssetLoader.loadGLTFClips(assetId, source.clips);

  const entity = world.createEntity('object');
  entity.setLabel(source.id);
  entity.addComponent(
    world.createComponent(Mesh3DComponent, {
      descriptor: { type: 'gltf', primitiveType: 'triangle-list', assetId },
    }),
  );
  entity.addComponent(world.createComponent(ModelBoundsComponent, { bounds: modelBounds(model) }));
  entity.addComponent(
    world.createComponent(Transform3DComponent, {
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    }),
  );
  entity.addComponent(world.createComponent(SkeletonComponent, {}));
  entity.addComponent(world.createComponent(AnimGraphComponent, {}));
  entity.addComponent(world.createComponent(WeatherExposureComponent, {}));
  entity.addComponent(world.createComponent(MeshRenderComponent, { visible: false }));
  world.addEntity(entity);
  return entity;
}
