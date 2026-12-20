import { readJson } from '@renderer/assets/download';
import { createSocketedModel } from '@ecs/entities/socketedModel';
import { attachWeaponBlade, weaponBladeOf } from '@ecs/entities/weaponBlade';
import { preloadEntities } from '@ecs/systems/rendering/preload';
import { mat4 } from 'gl-matrix';
import {
  type SkillWeaponMount,
  type SkillWeaponMounts,
  SkillWeaponComponent,
  type SkillWeaponTimeline,
} from '@ecs/components/combat/SkillWeaponComponent';
import { AnimGraphComponent } from '@ecs/components/rendering/AnimGraphComponent';
import type { SkillEffectMount } from '@ecs/components/rendering/SkillEffectsComponent';
import type { World } from '@ecs/core/ecs/World';
import {
  AnimGraphInstance,
  type AnimParamWrite,
  type AnimProgram,
  compileAnimGraph,
} from '@animation/graph/program';
import type { HGRPPreset } from '../formats/preset';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { AssetLoader } from '@renderer/webGPU/core/AssetLoader';
import { loadHGRPModel } from './model';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import type { HGRPClipTag } from '../formats/clips';
import type { HGRPAnimatorParameterWrite, HGRPBattle } from '../formats/battle';
import type { HGRPCharacter } from './character';
import type { HGRPMounts } from '../readers/context';
import { weaponTimelines } from '../readers/weaponTimelines';
import { animatorGraph, animatorParamWrite, modelController } from '../readers/animator';
import {
  HGRP_WORLD_WEAPONS_SCHEMA_VERSION,
  type HGRPWorldWeaponFile,
  type HGRPWorldWeaponMount,
  type HGRPWorldWeaponRow,
} from '../formats/world';
import { nodePaths } from '@animation/rig';

// The world model's own weapons (`<actor>/world/`, hgrp-cook convert convertWorldWeapons):
// models a character carries apart from the equipped weapon —
// minghe's horse, which his skills call in and ride. A skill shows and hides one by its index
// (CharWeaponVisibleAction) and drives its own Animator (CharWeaponAnimationAction); each becomes
// an entity carried on the character's MountPoint, playing its Animator's base layer as a graph,
// which SkillWeaponSystem drives from the character's cast.

/** A world weapon resolved on its character and loaded: everything its entity needs. */
export interface HGRPWorldWeapon {
  name: string;
  index: number;
  assetId: string;
  // Its WeaponMountPoints on its model, by name
  points: Map<string, SkillWeaponMount>;
  mounts: SkillWeaponMounts;
  program: AnimProgram | undefined;
  bySkill: Map<string, SkillWeaponTimeline>;
  shown: { idle: boolean; fight: boolean };
}

// The character's battle clips are its fight state's
const FIGHT_CLIPS: readonly HGRPClipTag[] = ['battle'];
// A cutscene's timeline has the character's own mounts for what it is seen with
const CUTSCENE_CLIPS: readonly HGRPClipTag[] = ['cutscene'];

/**
 * Where a world weapon mount stands on the character: its MountPoint, or a node of the world
 * model only, carried below the model root at its prefab default. A string says why it has none.
 */
export function hgrpWorldMount(
  mounts: HGRPMounts,
  target: HGRPWorldWeaponMount,
): SkillEffectMount | string {
  return target.fromRoot
    ? {
        node: mounts.root.node,
        local: mat4.multiply(new Float32Array(16), mounts.root.local, target.fromRoot),
      }
    : mounts.mount(target.mountPoint);
}

// A weapon's WeaponMountPoints on its model: on their nodes when it is posed, else on its root
// at their rest frames
function weaponPoints(
  row: HGRPWorldWeaponRow,
  model: GLTFModel,
  label: string,
): Map<string, SkillWeaponMount> {
  const points = new Map<string, SkillWeaponMount>();
  const nodes = model.nodes && model.roots ? nodePaths(model.nodes, model.roots) : undefined;
  for (const [name, point] of Object.entries(row.mountPoints)) {
    if (!nodes) {
      points.set(name, { node: 0, local: Float32Array.from(point.fromScene) });
      continue;
    }
    const node = point.node === '' ? model.roots![0] : nodes.get(point.node);
    if (node === undefined) {
      console.warn(`[hgrp] ${label}: mount point ${name} on ${point.node}, not in the model`);
      continue;
    }
    points.set(name, { node, local: Float32Array.from(point.socket) });
  }
  return points;
}

/**
 * Loads the world weapons of `character` that its skills `skillIds` or its idle / fight rule
 * show, resolved on its MountPoints. Never rejects: a weapon that fails is logged and left out.
 */
export async function loadHGRPWorldWeapons(
  character: HGRPCharacter,
  battle: HGRPBattle,
  mounts: HGRPMounts,
  skillIds: ReadonlySet<string>,
): Promise<HGRPWorldWeapon[]> {
  const files = character.source.worldFiles;
  const index = files['world/index.json'];
  if (!index) return [];
  let file: HGRPWorldWeaponFile;
  try {
    file = await readJson<HGRPWorldWeaponFile>(index);
  } catch (error) {
    console.error(`[hgrp] ${character.label}: world/index.json failed to load`, error);
    return [];
  }
  if (file.schemaVersion !== HGRP_WORLD_WEAPONS_SCHEMA_VERSION) {
    console.warn(
      `[hgrp] ${character.label}: world/index.json schema ${file.schemaVersion}, expected ` +
        `${HGRP_WORLD_WEAPONS_SCHEMA_VERSION} ` +
        `(re-run hgrp-cook convert); no world weapons`,
    );
    return [];
  }
  const loaded = await Promise.all(
    file.weapons.map(async (row): Promise<HGRPWorldWeapon | undefined> => {
      const label = `${character.label}/${row.name}`;
      const { animator } = row;
      const parameterOf = (write: HGRPAnimatorParameterWrite) =>
        animator
          ? animatorParamWrite(animator, write, (message) =>
              console.warn(`[hgrp] ${label}: ${message}`),
            )
          : undefined;
      const mountOf = (name: string): SkillWeaponMount | undefined => {
        const moved = mounts.mount(name);
        if (typeof moved === 'string') {
          console.warn(`[hgrp] ${label}: a skill moves it to ${moved}`);
          return undefined;
        }
        return { node: moved.node, local: Float32Array.from(moved.local) };
      };
      const bySkill = weaponTimelines(battle, skillIds, row.weaponIndex, parameterOf, mountOf);
      if (bySkill.size === 0 && !row.show.idle && !row.show.fight) return undefined;
      // Each weapon state carries it on its own node, reparented on entering the
      // state: aglina's staff is in her hand only while she fights
      const stateMount = (state: 'idle' | 'fight'): SkillWeaponMount | undefined => {
        const target = row.mount[state];
        if (!target) {
          if (row.show[state]) {
            console.warn(`[hgrp] ${label}: ${state} mount on another weapon, not carried here`);
          }
          return undefined;
        }
        const mount = hgrpWorldMount(mounts, target);
        if (typeof mount === 'string') {
          if (row.show[state]) console.warn(`[hgrp] ${label}: ${state} ${mount}`);
          return undefined;
        }
        return { node: mount.node, local: Float32Array.from(mount.local) };
      };
      const carried = { idle: stateMount('idle'), fight: stateMount('fight') };
      if (!carried.idle && !carried.fight) return undefined;
      const modelFile = files[`world/${row.model}`];
      const presetFile = files[`world/${row.preset}`];
      if (!modelFile || !presetFile) {
        console.warn(`[hgrp] ${label}: model or preset not in the asset set`);
        return undefined;
      }
      const assetId = `${character.assetId}/world/${row.name}`;
      let program: AnimProgram | undefined;
      try {
        program = row.animator
          ? compileAnimGraph(animatorGraph(modelController(row.name, row.animator)))
          : undefined;
        const preset = await readJson<HGRPPreset>(presetFile);
        await loadHGRPModel({
          model: modelFile,
          assetId,
          preset,
          textures: character.source.textures,
          flags: { maxPotential: character.maxPotential },
        });
        const clips = (row.animator?.states ?? []).flatMap((state) => {
          const source = state.clip && files[`world/${state.clip}`];
          return source && state.clipName ? [{ name: state.clipName, source }] : [];
        });
        await AssetLoader.loadGLTFClips(assetId, clips);
      } catch (error) {
        console.error(`[hgrp] ${label} failed to load`, error);
        return undefined;
      }
      const model = assetRegistry.getAssetDescriptor<'gltf'>(assetId)?.rawData as
        | GLTFModel
        | undefined;
      return {
        name: row.name,
        index: row.weaponIndex,
        points: model ? weaponPoints(row, model, label) : new Map(),
        assetId,
        mounts: carried,
        program,
        bySkill,
        shown: row.show,
      };
    }),
  );
  return loaded.filter((weapon): weapon is HGRPWorldWeapon => weapon !== undefined);
}

/**
 * Carries `character`'s world weapons as entities on its MountPoints, driven by its casts;
 * those of an earlier call go first. Their GPU resources are built at once, hidden, so the
 * first cast that shows one does not stall.
 */
export function attachHGRPWorldWeapons(
  world: World,
  character: HGRPCharacter,
  weapons: readonly HGRPWorldWeapon[],
): void {
  const host = character.entity;
  if (!host) return;
  removeHGRPWorldWeapons(world, character);
  const entities = weapons.map((weapon) => {
    const model = assetRegistry.getAssetDescriptor<'gltf'>(weapon.assetId)?.rawData as
      | GLTFModel
      | undefined;
    // A weapon with no skin (ardelia's staff) is drawn as it stands: a skeleton would wait for a
    // pose that never comes
    // SkillWeaponSystem moves it to its state's mount from the first frame on
    const start = (weapon.mounts.fight ?? weapon.mounts.idle)!;
    const entity = createSocketedModel(world, {
      label: `${character.label}/${weapon.name}`,
      assetId: weapon.assetId,
      host: host.id,
      node: start.node,
      local: start.local,
      skinned: model?.nodes !== undefined,
    });
    entity.addComponent(
      world.createComponent(AnimGraphComponent, {
        graph: weapon.program && new AnimGraphInstance(weapon.program),
      }),
    );
    entity.addComponent(
      world.createComponent(SkillWeaponComponent, {
        host: host.id,
        index: weapon.index,
        points: weapon.points,
        mounts: weapon.mounts,
        bySkill: weapon.bySkill,
        shown: weapon.shown,
        fightTags: FIGHT_CLIPS,
        absentIn: CUTSCENE_CLIPS,
      }),
    );
    // Swung in a sweep of its wielder's (laevat's ultimate sword), it strikes as a held weapon does
    const blade = model && weaponBladeOf(model);
    if (blade) attachWeaponBlade(world, entity, host.id, blade);
    return entity;
  });
  character.worldWeapons = entities;
  if (entities.length > 0) {
    preloadEntities(entities).catch((error: unknown) => {
      console.error(`[hgrp] ${character.label}: world weapons failed to preload`, error);
    });
  }
}

/** Takes `character`'s world weapons off the stage. */
export function removeHGRPWorldWeapons(world: World, character: HGRPCharacter): void {
  for (const entity of character.worldWeapons) world.removeEntity(entity);
  character.worldWeapons = [];
}
