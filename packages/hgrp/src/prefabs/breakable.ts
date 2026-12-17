import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { type BreakableBody, type BreakOptions, makeBreakable } from '@ecs/entities/breakable';
import { type ByteSource, readJson } from '@renderer/assets/download';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import type { ShardPart } from '@renderer/assets/shardMeshes';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import type { HGRPPreset } from '../formats/preset';
import { hgrpUndrawnReason } from '../render/material';
import { hgrpPhysique } from '../physique/physique';
import type { HGRPCharacter } from './character';

// Layers drawn over the body, not parts of it
const OVERLAYS = new Set([
  'HGRP/CharacterNPR_OverlayShadow',
  'HGRP/CharacterNPR_VFX',
  'HGRP/Effect/VFXBaseV2',
]);
const WHITE = [1, 1, 1];

/** A loaded body of the set that can be made to break. */
export interface HGRPBreakable {
  entity: Entity;
  assetId: string;
  preset: ByteSource;
  textures: Readonly<Record<string, ByteSource>>;
  mass: BreakableBody['mass'];
  // Metres a unit of its model is (1 if not given)
  scale?: number;
  // Mesh instances of the model that are no part of the body: they go when it breaks
  carried?: readonly number[];
}

/** A loaded character as what breaks, without its mounted props and weapons. */
export function hgrpCharacterBreakable(character: HGRPCharacter): HGRPBreakable {
  const { entity, assetId, label, source, mounts } = character;
  if (!entity) throw new Error(`[hgrp] ${label} is not loaded`);
  return {
    entity,
    assetId,
    preset: source.preset,
    textures: source.textures,
    mass: hgrpPhysique(character).mass,
    carried: mounts.flatMap((mount) => mount.instances),
  };
}

/** Lets `body` break (makeBreakable), coloured by its preset's materials. */
export function makeHGRPBreakable(
  world: World,
  body: HGRPBreakable,
  options: BreakOptions,
): Promise<void> {
  return makeBreakable(
    world,
    body.entity,
    { mass: body.mass, scale: body.scale, parts: () => shardParts(body) },
    options,
  );
}

async function shardParts({
  assetId,
  preset: file,
  textures,
  carried,
}: HGRPBreakable): Promise<ShardPart[]> {
  const model = assetRegistry.getAssetDescriptor<'gltf'>(assetId)?.rawData as GLTFModel | undefined;
  if (!model) throw new Error(`[hgrp] ${assetId} is not loaded`);
  const { materials } = await readJson<HGRPPreset>(file);
  const mounted = new Set(carried);
  return model.instances.flatMap((instance, index): ShardPart[] => {
    if (mounted.has(index)) return [];
    return model.meshes[instance.meshIndex].primitives.flatMap(({ material }, primitive) => {
      const preset =
        material.materialType === 'hgrp' ? materials[material.materialName] : undefined;
      if (!preset || OVERLAYS.has(preset.shader) || hgrpUndrawnReason(preset.shader)) return [];
      const [r, g, b] = preset.colors._BaseColor ?? WHITE;
      const texture = textures[preset.textures._BaseMap];
      return [{ instance: index, primitive, texture, color: [r, g, b] }];
    });
  });
}
