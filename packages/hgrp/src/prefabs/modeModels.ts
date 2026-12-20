// The models a character's combat modes draw it with (a mode's overrideModelKey: zhuangfy's
// UltMode costume). A mode model is the character's rig in another costume (hgrp-cook convert
// convertModeModels), so it plays nothing of its own: it is posed from the character's
// skeleton (PoseSourceComponent) and carried at its origin, and entering its mode shows it in
// place of the character's body (CombatStatesComponent).
import { mat4 } from 'gl-matrix';
import { readJson } from '@renderer/assets/download';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import type { HGRPPreset } from '../formats/preset';
import { loadHGRPModel } from './model';
import { Mesh3DComponent } from '@ecs/components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { ModeModelsComponent } from '@ecs/components/rendering/ModeModelsComponent';
import { PoseSourceComponent } from '@ecs/components/rendering/PoseSourceComponent';
import { SkeletonComponent } from '@ecs/components/rendering/SkeletonComponent';
import { SocketComponent } from '@ecs/components/rendering/SocketComponent';
import { VisibilityParentComponent } from '@ecs/components/rendering/VisibilityParentComponent';
import { MeshRenderComponent } from '@ecs/components/rendering/render/MeshRenderComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { preloadEntities } from '@ecs/systems/rendering/preload';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import type { HGRPBattle } from '../formats/battle';
import { type HGRPCharacter, hgrpCharacterModel } from './character';
import { attachHGRPEyes } from './eyes';
import { hgrpModeOpenings } from '../readers/combat';

// The models being attached, by the character's entity: a second ask waits for the first
const attaching = new WeakMap<Entity, Promise<void>>();

/**
 * Loads the models of `battle`'s modes that draw the character with one and stands each as an
 * entity posed from it, hidden until its mode is on; their GPU resources are built before this
 * returns. Once per character: a character that has them keeps them. A model missing from the
 * asset set, or failing to load, is left out with a warning.
 */
export function attachHGRPModeModels(
  world: World,
  character: HGRPCharacter,
  battle: HGRPBattle,
): Promise<void> {
  const host = character.entity;
  const model = hgrpCharacterModel(character);
  if (!host || !model || host.tryGetComponent(ModeModelsComponent)) return Promise.resolve();
  let pending = attaching.get(host);
  if (!pending) {
    pending = attach(world, character, host, model, battle).finally(() => attaching.delete(host));
    attaching.set(host, pending);
  }
  return pending;
}

async function attach(
  world: World,
  character: HGRPCharacter,
  host: Entity,
  model: GLTFModel,
  battle: HGRPBattle,
): Promise<void> {
  const keys = new Map<string, string[]>();
  for (const mode of battle.modes) {
    if (mode.model) keys.set(mode.model, [...(keys.get(mode.model) ?? []), mode.id]);
  }
  if (keys.size === 0) return;

  const loaded = await Promise.all(
    [...keys].map(async ([key, modes]) => {
      const files = character.source.modeFiles;
      const modelFile = files[`modes/${key}/${key}.glb`];
      const presetFile = files[`modes/${key}/preset.json`];
      const label = `${character.label}/modes/${key}`;
      if (!modelFile || !presetFile) {
        console.warn(`[hgrp] ${label}: not in the asset set; its modes keep the character's model`);
        return undefined;
      }
      const assetId = `${character.assetId}/modes/${key}`;
      const preset = await readJson<HGRPPreset>(presetFile);
      try {
        await loadHGRPModel({
          model: modelFile,
          assetId,
          preset,
          textures: character.source.textures,
          flags: { maxPotential: character.maxPotential },
        });
      } catch (error) {
        console.error(`[hgrp] ${label} failed to load`, error);
        return undefined;
      }
      const entity = modeModelEntity(world, host, label, assetId);
      const drawn = assetRegistry.getAssetDescriptor<'gltf'>(assetId)?.rawData as GLTFModel;
      attachHGRPEyes(world, entity, drawn, preset.headJoint);
      return { modes, entity };
    }),
  );
  const models = loaded.filter((row) => row !== undefined);
  if (models.length === 0) return;
  await preloadEntities(models.map((row) => row.entity));
  host.addComponent(
    world.createComponent(ModeModelsComponent, {
      models: models.flatMap(({ modes, entity }) =>
        modes.map((mode) => ({ mode, entity: entity.id })),
      ),
      body: bodyInstances(model, character),
      openings: hgrpModeOpenings(battle),
    }),
  );
}

function modeModelEntity(world: World, host: Entity, label: string, assetId: string): Entity {
  const entity = world.createEntity('object');
  entity.setLabel(label);
  entity.addComponent(
    world.createComponent(Mesh3DComponent, {
      descriptor: { type: 'gltf', primitiveType: 'triangle-list', assetId },
    }),
  );
  entity.addComponent(
    world.createComponent(Transform3DComponent, {
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    }),
  );
  entity.addComponent(world.createComponent(SkeletonComponent, {}));
  entity.addComponent(world.createComponent(PoseSourceComponent, { source: host.id }));
  entity.addComponent(
    world.createComponent(SocketComponent, { host: host.id, local: mat4.create() }),
  );
  entity.addComponent(world.createComponent(VisibilityParentComponent, { parent: host.id }));
  entity.addComponent(world.createComponent(MeshRenderComponent, { visible: false }));
  world.addEntity(entity);
  return entity;
}

// The character's own mesh instances, the props mounted on it left out: those stay with it
function bodyInstances(model: GLTFModel, character: HGRPCharacter): number[] {
  const mounted = new Set(character.mounts.flatMap((mount) => mount.instances));
  return model.instances.flatMap((_, index) => (mounted.has(index) ? [] : [index]));
}
