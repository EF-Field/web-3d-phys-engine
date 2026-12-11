import { preloadEntities } from '@ecs/systems/rendering/preload';
import { EntityBlackboardComponent } from '@ecs/components/combat/EntityBlackboardComponent';
import { SkillCastComponent } from '@ecs/components/combat/SkillCastComponent';
import {
  type ClipSkill,
  type StateSkill,
  StateSkillsComponent,
} from '@ecs/components/combat/StateSkillsComponent';
import { SkillSpawnsComponent } from '@ecs/components/combat/SkillSpawnsComponent';
import { EntityRenderVfxComponent } from '@ecs/components/rendering/EntityRenderVfxComponent';
import { SkillCameraComponent } from '@ecs/components/rendering/camera/SkillCameraComponent';
import {
  type LoadedSkillEffect,
  type SkillEffectAction,
  SkillEffectsComponent,
} from '@ecs/components/rendering/SkillEffectsComponent';
import {
  UltimateShowComponent,
  type UltimateShowWindow,
} from '@ecs/components/rendering/UltimateShowComponent';
import type { World } from '@ecs/core/ecs/World';
import { ACTION_STATES } from '@animation/locomotion/graph';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import type { EntityRenderVfxAsset } from '@renderer/assets/vfx/resources';
import type { HGRPBattle } from '../formats/battle';
import type { HGRPContent } from '../content';
import { type HGRPCharacter, hgrpCharacterModel, hgrpPoolClipName } from './character';
import { hgrpClipCasts, hgrpCombatCasts } from '../readers/combat';
import { type HGRPSkillCameras, loadHGRPSkillCameras } from '../readers/skillCamera';
import {
  characterMounts,
  EffectActionReader,
  readSkillEffects,
  SELF_SOURCES,
} from '../readers/effectActions';
import { type HGRPSkillSpawns, resolveHGRPSkillSpawns } from '../readers/skillSpawns';
import type { HGRPEntityLibrary } from './entityModels';
import { attachHGRPWorldWeapons, type HGRPWorldWeapon, loadHGRPWorldWeapons } from './worldWeapons';

// The effects of a character's skills (`<actor>/battle.json`, hgrp-cook battle):
// the EffectActions on the timelines of the skills its actions cast become its
// SkillEffectsComponent, which SkillEffectSystem plays as the cast the SkillCastComponent reports
// runs. The control mode's graph is the action layer: its action states cast the battle data's
// skills (StateSkillsComponent) — an attack segment the normal attack list's skill of the same
// place, the skill state the normal skill, a dodge or a dash the dodge skill. Out of control
// mode a clip played by hand casts the skill whose animation it is, on the clip's clock.
//
// Actions depending on runtime blackboard values or viewport anchoring are left out and counted.
// Actions nested in branch actions are read along the decided branch (or the primary branch when
// decided at runtime). What the skills spawn — ability entities, projectiles — is read by
// @hgrp/readers/skillSpawns.ts and shares the loaded effects.

/** A character's skill effects, resolved on its model and loaded. */
export interface HGRPSkillVfx {
  byState: Record<string, StateSkill>;
  // The skills the pool's clips play, for a clip played by hand (the preview)
  byClip: Record<string, ClipSkill[]>;
  bySkill: Map<string, SkillEffectAction[]>;
  spawns: HGRPSkillSpawns;
  // Every prefab effect the skills and what they spawn play, by name
  effects: Map<string, LoadedSkillEffect>;
  // Every entity render VFX referenced by battle EffectActions or EffectSetting.entityVfx, by name
  entityEffects: Map<string, EntityRenderVfxAsset>;
  // The views the skills take over (@hgrp/readers/skillCamera.ts)
  cameras: HGRPSkillCameras;
  // The world model's own weapons the skills show and animate (worldWeapons.ts)
  worldWeapons: HGRPWorldWeapon[];
  // Where on each skill's timeline only the caster is seen (UltimateShowAction), in seconds
  ultimateShows: Map<string, UltimateShowWindow[]>;
  // The character's blackboard as its template starts it (battle.json entityBlackboard)
  blackboard: Record<string, number>;
}

/**
 * The skill each action state of the control mode's graph casts: the attack and skill states
 * as hgrpCombat builds them, a dodge or a dash the dodge skill.
 */
function skillsByState(battle: HGRPBattle): Record<string, StateSkill> {
  const byState = hgrpCombatCasts(battle);
  const dodge = battle.bundle.dodgeSkillId;
  if (typeof dodge === 'string' && dodge) {
    const dodges = [
      ACTION_STATES.dodgeBack,
      ACTION_STATES.dodgeForward,
      ACTION_STATES.dash('l'),
      ACTION_STATES.dash('r'),
    ];
    for (const state of dodges) byState[state] = { skill: dodge, cast: state, offset: 0 };
  }
  return byState;
}

/**
 * `character`'s skill effects, loaded and compiled (so the first cast of each does not stall).
 * They load once per load of the character (reset() forgets them), the first time something
 * asks; every caller shares that set. `progress` and `compiling` hear the load that does the
 * work, not a later call that shares it.
 */
export function hgrpCharacterSkills(
  content: HGRPContent,
  character: HGRPCharacter,
  hooks: {
    progress?: { add(count: number): void; done(): void };
    compiling?: () => void;
  } = {},
): Promise<HGRPSkillVfx | undefined> {
  if (!character.skills) {
    const load = loadHGRPSkillVfx(
      content,
      character,
      hgrpCharacterModel(character),
      hooks.progress,
    ).then(async (skills) => {
      hooks.compiling?.();
      if (skills) await preloadHGRPSkillVfx(skills);
      return skills;
    });
    // A failed load must not stay memoised, or the character never gets its effects
    load.catch(() => {
      if (character.skills === load) character.skills = undefined;
    });
    character.skills = load;
  }
  return character.skills;
}

/**
 * Loads the effects of the skills `character`'s actions cast, resolved on `model`. Never
 * rejects: without battle data or a model there are none, an effect that fails to load is
 * logged and left out. `progress` hears how many effects there are and each one that settles.
 */
export async function loadHGRPSkillVfx(
  content: HGRPContent,
  character: HGRPCharacter,
  model: GLTFModel | undefined,
  progress?: { add(count: number): void; done(): void },
): Promise<HGRPSkillVfx | undefined> {
  let battle: HGRPBattle | undefined;
  try {
    battle = await content.battle(character.source.battlePath);
  } catch (error) {
    console.error(`[hgrp] ${character.label}: battle.json failed to load`, error);
    return undefined;
  }
  if (!battle || !model) return undefined;
  const mounts = characterMounts(battle, model);
  if (!mounts) {
    console.warn(`[hgrp] ${character.label}: battle.json has no mount points; no skill effects`);
    return undefined;
  }
  const reader = new EffectActionReader(battle, mounts, SELF_SOURCES.character);
  const byState = skillsByState(battle);
  const byClip = hgrpClipCasts(battle, (clip) => hgrpPoolClipName(character, clip));
  const skillIds = new Set([
    ...Object.values(byState).map((entry) => entry.skill),
    ...Object.values(byClip).flatMap((parts) => parts.map((part) => part.skill)),
  ]);
  const bySkill = new Map<string, SkillEffectAction[]>();
  const ultimateShows = new Map<string, UltimateShowWindow[]>();
  for (const skillId of skillIds) {
    const skill = battle.skills[skillId];
    if (!skill) continue;
    const { frameRate } = skill;
    const shows = skill.actions.flatMap((action) =>
      action.kind === 'ultimateShow'
        ? [{ start: action.start / frameRate, end: action.end / frameRate }]
        : [],
    );
    if (shows.length) ultimateShows.set(skillId, shows);
    bySkill.set(skillId, readSkillEffects(battle, skill, reader, 'character'));
  }
  const effects = new Map<string, LoadedSkillEffect>();
  const entityEffects = new Map<string, EntityRenderVfxAsset>();
  let entityLibrary: HGRPEntityLibrary | undefined;
  try {
    entityLibrary = await content.entities();
  } catch (error) {
    console.error('[hgrp] _entities/index.json failed to load', error);
  }
  const resolved = resolveHGRPSkillSpawns(battle, skillIds, mounts, effects, entityLibrary?.file);
  const { spawns } = resolved;
  const entityModels = [...spawns.entityModels].map(async ([entity, id]) => {
    try {
      const model = await entityLibrary!.model(id);
      const scale = entityLibrary!.file.entities[entity]?.scale ?? 1;
      spawns.library.models.set(entity, { ...model, scale });
    } catch (error) {
      console.error(`[hgrp] ${character.label}: entity model ${id} failed to load`, error);
    }
  });
  const allActions = [...bySkill.values(), ...spawns.library.effects.values()].flat();
  const names = new Set(
    allActions.filter((a) => a.kind !== 'entityVfx').map((a) => a.effect),
  );
  const entityVfxNames = new Set(
    allActions.filter((a) => a.kind === 'entityVfx').map((a) => a.effect),
  );
  progress?.add(names.size + entityVfxNames.size);
  const cameras = loadHGRPSkillCameras(
    content.assets,
    character.label,
    battle,
    skillIds,
    mounts.root,
  );
  const worldWeapons = loadHGRPWorldWeapons(character, battle, mounts, skillIds);
  const loadEntityVfx = (name: string) =>
    content.effects
      .loadEntity(name)
      .then(({ asset }) => void entityEffects.set(name, asset))
      .catch((error: unknown) => {
        console.error(`[hgrp] ${character.label}: entity effect ${name} failed to load`, error);
      })
      .finally(() => progress?.done());

  await Promise.all([
    ...[...names].map((name) =>
      content.effects
        .load(name)
        .then(({ effect, resources }) => void effects.set(name, { effect, resources }))
        .catch((error: unknown) => {
          console.error(`[hgrp] ${character.label}: skill effect ${name} failed to load`, error);
        })
        .finally(() => progress?.done()),
    ),
    ...[...entityVfxNames].map(loadEntityVfx),
  ]);
  // Also load any EffectSetting.entityVfx referenced by loaded battle prefab effects
  const extraEntityVfx = new Set<string>();
  for (const { effect } of effects.values()) {
    for (const name of effect.entityVfx) {
      if (!entityVfxNames.has(name)) extraEntityVfx.add(name);
    }
  }
  if (extraEntityVfx.size > 0) {
    progress?.add(extraEntityVfx.size);
    await Promise.all([...extraEntityVfx].map(loadEntityVfx));
  }
  await Promise.all(entityModels);
  for (const [what, skips] of [
    ['skill effect actions', reader.skips],
    ['skill spawns', resolved.skips],
  ] as const) {
    if (skips.counts.size > 0) {
      console.log(
        `[hgrp] ${character.label}: ${what} left out —`,
        Object.fromEntries(skips.counts),
      );
    }
  }
  return {
    byState,
    byClip,
    bySkill,
    spawns,
    effects,
    entityEffects,
    cameras: await cameras,
    worldWeapons: await worldWeapons,
    ultimateShows,
    blackboard: Object.fromEntries(battle.entityBlackboard.map((e) => [e.key, e.valueDouble])),
  };
}

/**
 * Builds the GPU resources of every skill effect and spawned entity model
 * (WebGPURenderSystem.preload) before the first cast shows one: one drawn first on the frame its
 * skill spawns it stalls the frames that compile its pipelines.
 */
export function preloadHGRPSkillVfx(skills: HGRPSkillVfx): Promise<void> {
  const models = new Set([...skills.spawns.library.models.values()].map((m) => m.assetId));
  return preloadEntities([], [...skills.effects.values()], [...models]);
}

/** Whether `character`'s entity casts its skills (attachHGRPSkillVfx). */
export function hasHGRPSkillVfx(character: HGRPCharacter): boolean {
  return Boolean(character.entity?.tryGetComponent(StateSkillsComponent));
}

/**
 * Gives `character`'s entity its skill effects, cast from its control-mode graph's action
 * states or from a skill clip played by hand, and its world weapons. Effects and entities it
 * spawned earlier stay with it. The view stays the user's: setHGRPSkillCamera lets the skills
 * take it over.
 */
export function attachHGRPSkillVfx(
  world: World,
  character: HGRPCharacter,
  skills: HGRPSkillVfx | undefined,
): void {
  const entity = character.entity;
  if (!entity || !skills) return;
  if (!entity.tryGetComponent(SkillCastComponent)) {
    entity.addComponent(world.createComponent(SkillCastComponent, {}));
  }
  const held = entity.tryGetComponent(SkillEffectsComponent);
  if (held) {
    held.bySkill = skills.bySkill;
    held.effects = skills.effects;
  } else {
    const component = world.createComponent(SkillEffectsComponent, {
      bySkill: skills.bySkill,
    }) as SkillEffectsComponent;
    component.effects = skills.effects;
    entity.addComponent(component);
  }
  const { bySkill, library, aims } = skills.spawns;
  const spawning = entity.tryGetComponent(SkillSpawnsComponent);
  if (spawning) {
    spawning.bySkill = bySkill;
    spawning.library = library;
    spawning.aims = aims;
  } else {
    entity.addComponent(world.createComponent(SkillSpawnsComponent, { bySkill, library, aims }));
  }
  const shows = entity.tryGetComponent(UltimateShowComponent);
  if (shows) shows.bySkill = skills.ultimateShows;
  else {
    entity.addComponent(
      world.createComponent(UltimateShowComponent, { bySkill: skills.ultimateShows }),
    );
  }
  const casting = entity.tryGetComponent(StateSkillsComponent);
  if (casting) {
    casting.byState = skills.byState;
    casting.byClip = skills.byClip;
  } else {
    entity.addComponent(
      world.createComponent(StateSkillsComponent, {
        byState: skills.byState,
        byClip: skills.byClip,
      }),
    );
  }
  // Values the user set on a character keep across a reload of its skills
  const board = entity.tryGetComponent(EntityBlackboardComponent);
  if (board) {
    for (const [key, value] of Object.entries(skills.blackboard)) {
      if (!board.values.has(key)) board.values.set(key, value);
    }
  } else {
    entity.addComponent(
      world.createComponent(EntityBlackboardComponent, { values: skills.blackboard }),
    );
  }
  attachHGRPWorldWeapons(world, character, skills.worldWeapons);
  const weapons = new Map<number, string>();
  character.weapon?.entities.forEach((weaponEntity, index) => {
    weapons.set(index, weaponEntity.id);
  });
  skills.worldWeapons.forEach((weapon, index) => {
    const weaponEntity = character.worldWeapons[index];
    if (weaponEntity) weapons.set(weapon.weaponIndex, weaponEntity.id);
  });
  const skillEffects = entity.tryGetComponent(SkillEffectsComponent);
  if (skillEffects) skillEffects.weapons = weapons;

  // Ensure the battle host carries an EntityRenderVfxComponent registered with all skill entity VFX
  if (skills.entityEffects.size > 0) {
    let vfx = entity.tryGetComponent(EntityRenderVfxComponent);
    if (!vfx) {
      vfx = world.createComponent(EntityRenderVfxComponent, {
        clock: { kind: 'free' },
      }) as EntityRenderVfxComponent;
      entity.addComponent(vfx);
    }
    for (const asset of skills.entityEffects.values()) vfx.register(asset);
  }
}

/**
 * Lets the views `skills` take over drive the camera while `character` casts them (control
 * mode), or, without skills, keeps the camera the user's.
 */
export function setHGRPSkillCamera(
  world: World,
  character: HGRPCharacter,
  skills: HGRPSkillVfx | undefined,
): void {
  const entity = character.entity;
  if (!entity) return;
  const cameras = entity.tryGetComponent(SkillCameraComponent);
  if (!skills) {
    if (cameras) entity.removeComponent(SkillCameraComponent.componentName);
    return;
  }
  const { bySkill, impulses, timeScales, actorVisibilities, mount } = skills.cameras;
  if (cameras) {
    cameras.bySkill = bySkill;
    cameras.impulses = impulses;
    cameras.timeScales = timeScales;
    cameras.actorVisibilities = actorVisibilities;
    cameras.mount = mount;
  } else {
    entity.addComponent(
      world.createComponent(SkillCameraComponent, {
        bySkill,
        impulses,
        timeScales,
        actorVisibilities,
        mount,
      }),
    );
  }
}
