import { preloadEntities } from '@ecs/systems/rendering/preload';
import { EntityBlackboardComponent } from '@ecs/components/combat/EntityBlackboardComponent';
import { SkillCastComponent } from '@ecs/components/combat/SkillCastComponent';
import {
  type ClipSkill,
  type StateSkill,
  StateSkillsComponent,
} from '@ecs/components/combat/StateSkillsComponent';
import {
  type SkillSpawnAction,
  SkillSpawnsComponent,
} from '@ecs/components/combat/SkillSpawnsComponent';
import {
  TimeDilationComponent,
  type TimeDilationWindow,
} from '@ecs/components/combat/TimeDilationComponent';
import { SkillCameraComponent } from '@ecs/components/rendering/camera/SkillCameraComponent';
import { EntityRenderVfxComponent } from '@ecs/components/rendering/EntityRenderVfxComponent';
import { SkillPartsComponent } from '@ecs/components/rendering/SkillPartsComponent';
import {
  type LoadedSkillEffect,
  type SkillEffectAction,
  SkillEffectsComponent,
} from '@ecs/components/rendering/SkillEffectsComponent';
import {
  SkillVisibilityComponent,
  type SkillVisibilityWindow,
} from '@ecs/components/rendering/SkillVisibilityComponent';
import {
  UltimateShowComponent,
  type UltimateShowWindow,
} from '@ecs/components/rendering/UltimateShowComponent';
import type { World } from '@ecs/core/ecs/World';
import { ACTION_STATES } from '@animation/locomotion/graph';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import type { HGRPBattle } from '../formats/battle';
import type { HGRPContent } from '../content';
import { type HGRPCharacter, hgrpCharacterModel, hgrpPoolClipName } from './character';
import { loadRendererVfx } from './clipEffects';
import { hgrpClipCasts, hgrpCombatCasts } from '../readers/combat';
import { type HGRPSkillCameras, loadHGRPSkillCameras } from '../readers/skillCamera';
import { characterMounts, Skips } from '../readers/context';
import { EffectActionReader, SELF_TARGETS } from '../readers/effectActions';
import { type HGRPSkillSpawns, resolveHGRPSkillSpawns } from '../readers/skillSpawns';
import { type HGRPSkillParts, skillParts } from '../readers/skillParts';
import { skillVisibility } from '../readers/skillVisibility';
import { skillTimeDilations } from '../readers/timeDilation';
import { type HGRPCharacterSounds, hgrpCharacterSounds } from './sounds';
import type { HGRPEntityLibrary } from './entityModels';
import { hgrpWeaponCastVisibility, setHGRPWeaponCastVisibility } from './weapon';
import type { CastVisibility } from '@ecs/components/rendering/ParameterToggleComponent';
import { attachHGRPWorldWeapons, type HGRPWorldWeapon, loadHGRPWorldWeapons } from './worldWeapons';

// The effects of a character's skills (`<actor>/battle.json`, hgrp-cook battle):
// the EffectActions on the timelines of the skills its actions cast become its
// SkillEffectsComponent, which SkillEffectSystem plays as the cast the SkillCastComponent reports
// runs. The control mode's graph is the action layer: its action states cast the battle data's
// skills (StateSkillsComponent) — an attack segment the normal attack list's skill of the same
// place, the skill state the normal skill, a dodge or a dash the dodge skill. Out of control
// mode a clip played by hand casts the skill whose animation it is, on the clip's clock.
//
// An action is resolved here for the cases the viewer can stand for (where its effect spawns,
// how it follows its mount, how long it lives); an action it cannot (a target other than the caster, a mount on a world
// weapon, a value from a blackboard, ...) is left out and counted, never guessed.
// Actions nested in branch actions are in the cooked timeline only where the branch is decided
// by which character casts (CheckMainCharacterCondition). What the skills spawn — ability
// entities, projectiles — is read by @hgrp/readers/skillSpawns.ts and shares the loaded effects.

/**
 * A character's skill effects, resolved on its model. What they play is known; the effects and
 * the entity models are loaded, and their GPU resources built, only for the skills a caller asks
 * for (loadHGRPSkillEffects): `effects` holds those loaded so far.
 */
export interface HGRPSkillVfx {
  byState: Record<string, StateSkill>;
  // The skills the pool's clips play, for a clip played by hand (the preview)
  byClip: Record<string, ClipSkill[]>;
  bySkill: Map<string, SkillEffectAction[]>;
  spawns: HGRPSkillSpawns;
  // What the skills sound and say
  sounds: HGRPCharacterSounds | undefined;
  // Every effect the skills and what they spawn play, by name
  effects: Map<string, LoadedSkillEffect>;
  // The views the skills take over (@hgrp/readers/skillCamera.ts)
  cameras: HGRPSkillCameras;
  // What the skills say of the equipped weapon's visibility (weapon.ts)
  weaponVisibility: Map<string, readonly CastVisibility[]>;
  // The world model's own weapons the skills show and animate (worldWeapons.ts)
  worldWeapons: HGRPWorldWeapon[];
  // Where on each skill's timeline only the caster is seen (UltimateShowAction), in seconds
  ultimateShows: Map<string, UltimateShowWindow[]>;
  // What each skill's timeline shows and hides of the caster (ShowHideActorAction), in seconds
  visibility: Map<string, SkillVisibilityWindow[]>;
  // The mesh groups of the model each skill's timeline shows and hides, in seconds
  parts: HGRPSkillParts;
  // The slow motions and hit stops each skill's timeline sets off on the caster, in seconds
  dilations: Map<string, TimeDilationWindow[]>;
  // The character's blackboard as its template starts it (battle.json entityBlackboard)
  blackboard: Record<string, number>;
  // Each effect (`effect:<name>`) and entity model (`model:<entity>`) asked for, loaded or under way
  loads: Map<string, Promise<void>>;
  // The entity library the spawned entities' models come from
  entityLibrary: HGRPEntityLibrary | undefined;
}

/**
 * The skill each action state of the control mode's graph casts: the attack and skill states
 * as hgrpCombat builds them, a dodge or a dash the dodge skill.
 */
function skillsByState(battle: HGRPBattle): Record<string, StateSkill> {
  const byState = hgrpCombatCasts(battle);
  const dodge = battle.bundle.dodge;
  if (dodge) {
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
 * `character`'s skills, resolved once per load of the character (reset() forgets them), the first
 * time something asks; every caller shares them. Nothing of their effects is loaded here.
 */
export function hgrpCharacterSkills(
  content: HGRPContent,
  character: HGRPCharacter,
): Promise<HGRPSkillVfx | undefined> {
  if (!character.skills) {
    const load = loadHGRPSkillVfx(content, character, hgrpCharacterModel(character));
    // A failed load must not stay memoised, or the character never gets its effects
    load.catch(() => {
      if (character.skills === load) character.skills = undefined;
    });
    character.skills = load;
  }
  return character.skills;
}

/**
 * Loads what the casts of `skillIds` play (every skill of the character without them) and builds
 * its GPU resources, so the first cast of each does not stall: the effects of the skills and of
 * everything they spawn, down the chain, and the spawned entities' models. What an earlier call
 * loaded is not loaded again. `progress` hears how many effects there are to load and each one
 * that settles; `compiling`, when they are all in and their pipelines are being built. The
 * character's sounds are read along with them, which nothing waits for.
 */
export async function loadHGRPSkillEffects(
  content: HGRPContent,
  character: HGRPCharacter,
  skills: HGRPSkillVfx,
  skillIds?: Iterable<string>,
  hooks: {
    progress?: { add(count: number): void; done(): void };
    compiling?: () => void;
  } = {},
): Promise<void> {
  void skills.sounds?.bank.load(skills.sounds.files);
  const needs = skillNeeds(skills, skillIds ?? skills.bySkill.keys());
  // Not asked for, so that they still load once effects are on
  if (!content.effects.enabled) needs.effects.clear();
  const fresh: { effects: string[]; models: string[] } = { effects: [], models: [] };
  const wornEffects = new Set([...needs.worn.values()].flatMap((names) => [...names]));
  const waits: Promise<void>[] = [];
  const newEffects = [...needs.effects].filter((name) => !skills.loads.has(`effect:${name}`));
  hooks.progress?.add(newEffects.length);
  for (const name of needs.effects) {
    const key = `effect:${name}`;
    let load = skills.loads.get(key);
    if (!load) {
      fresh.effects.push(name);
      load = content.effects
        .load(name, character.label)
        .then(async (loaded) => {
          if (!loaded) return;
          const { effect, resources } = loaded;
          if (wornEffects.has(name))
            await loadWornVfx(content, character, skills, effect.entityVfx);
          skills.effects.set(name, { effect, resources });
        })
        .catch((error: unknown) => {
          console.error(`[hgrp] ${character.label}: skill effect ${name} failed to load`, error);
        })
        .finally(() => hooks.progress?.done());
      skills.loads.set(key, load);
    }
    waits.push(load);
  }
  const { library } = skills.spawns;
  for (const entity of needs.models) {
    const key = `model:${entity}`;
    let load = skills.loads.get(key);
    if (!load) {
      const id = skills.spawns.entityModels.get(entity)!;
      const entities = skills.entityLibrary;
      fresh.models.push(entity);
      load = (async () => {
        if (!entities) return;
        try {
          const model = await entities.model(id, character.label);
          const scale = entities.file.entities[entity]?.scale ?? 1;
          library.models.set(entity, { ...model, scale });
        } catch (error) {
          console.error(`[hgrp] ${character.label}: entity model ${id} failed to load`, error);
        }
      })();
      skills.loads.set(key, load);
    }
    waits.push(load);
  }
  await Promise.all(waits);
  // The character's renderers wear the render VFX of the effects its own casts play on it
  const host = character.entity?.tryGetComponent(EntityRenderVfxComponent);
  if (host) {
    const worn = [...needs.host].flatMap(
      (name) => skills.effects.get(name)?.effect.entityVfx ?? [],
    );
    await loadRendererVfx(content, character, host, [...new Set(worn)]);
  }
  if (fresh.effects.length === 0 && fresh.models.length === 0) return;
  hooks.compiling?.();
  const effects = fresh.effects.flatMap((name) => {
    const loaded = skills.effects.get(name);
    return loaded ? [loaded] : [];
  });
  const models = fresh.models.flatMap((entity) => {
    const model = library.models.get(entity);
    return model ? [model.assetId] : [];
  });
  const worn = [...needs.worn].flatMap(([entity, names]) => {
    const model = library.models.get(entity);
    const vfx = [...names]
      .flatMap((name) => skills.effects.get(name)?.effect.entityVfx ?? [])
      .flatMap((name) => library.rendererVfx.get(name) ?? []);
    return model && vfx.length > 0 ? [{ assetId: model.assetId, vfx }] : [];
  });
  await preloadEntities([], effects, [...new Set(models)], worn);
}

/** Forgets the effects loaded for `skills`, so that casts play none until they load again. */
export function dropHGRPSkillEffects(skills: HGRPSkillVfx): void {
  skills.effects.clear();
  for (const key of skills.loads.keys()) if (key.startsWith('effect:')) skills.loads.delete(key);
}

/**
 * The effects and spawned entity models the casts of `skillIds` play: their own effect actions,
 * and those of every skill what they spawn casts, transitively.
 */
function skillNeeds(
  skills: HGRPSkillVfx,
  skillIds: Iterable<string>,
): {
  effects: Set<string>;
  host: Set<string>;
  models: Set<string>;
  worn: Map<string, Set<string>>;
} {
  const { library, entityModels } = skills.spawns;
  const effects = new Set<string>();
  // Those the character's own timelines play on it
  const host = new Set<string>();
  const models = new Set<string>();
  // By spawned entity, the effects whose render VFX it wears: they are loaded with them
  const worn = new Map<string, Set<string>>();
  const visited = new Set<string>();
  const pending: string[] = [];
  const queue = (skill: string) => {
    if (visited.has(skill)) return;
    visited.add(skill);
    pending.push(skill);
  };
  // `kept`: the entities the cast keeps, by key
  const visit = (actions: readonly SkillSpawnAction[], kept = new Map<string, string>()) => {
    for (const action of actions) {
      if (action.kind === 'entity') {
        if (action.key !== undefined) kept.set(action.key, action.entity.id);
        if (entityModels.has(action.entity.id)) models.add(action.entity.id);
        if (action.skill) queue(action.skill);
      } else if (action.kind === 'projectile') {
        queue(action.projectile.skill);
      } else if (action.kind === 'wear') {
        effects.add(action.effect);
        const on = typeof action.on === 'object' ? kept.get(action.on.context) : undefined;
        if (on !== undefined) worn.set(on, (worn.get(on) ?? new Set()).add(action.effect));
      } else if (action.kind === 'branch') {
        visit(action.then, kept);
        visit(action.else, kept);
      }
    }
  };
  for (const id of skillIds) {
    for (const action of skills.bySkill.get(id) ?? []) {
      effects.add(action.effect);
      host.add(action.effect);
    }
    visit(skills.spawns.bySkill.get(id) ?? []);
  }
  while (pending.length > 0) {
    const skill = pending.pop()!;
    for (const action of library.effects.get(skill) ?? []) effects.add(action.effect);
    visit(library.spawns.get(skill) ?? []);
  }
  return { effects, host, models, worn };
}

async function loadWornVfx(
  content: HGRPContent,
  character: HGRPCharacter,
  skills: HGRPSkillVfx,
  names: readonly string[],
): Promise<void> {
  const { rendererVfx } = skills.spawns.library;
  await Promise.all(
    names.map(async (name) => {
      if (!rendererVfx.has(name)) {
        const loaded = await content.effects.loadEntity(name, character.label);
        if (loaded) rendererVfx.set(name, loaded.asset);
      }
    }),
  );
}

/**
 * Resolves the skills `character`'s actions cast on `model`: what each plays and spawns, its
 * cameras and world weapons. Never rejects: without battle data or a model there are none.
 */
async function loadHGRPSkillVfx(
  content: HGRPContent,
  character: HGRPCharacter,
  model: GLTFModel | undefined,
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
  const reader = new EffectActionReader(mounts, SELF_TARGETS.character);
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
    bySkill.set(
      skillId,
      skill.actions.flatMap((action) => {
        const read = action.kind === 'effect' ? reader.read(action, frameRate) : undefined;
        return read ? [read] : [];
      }),
    );
  }
  const effects = new Map<string, LoadedSkillEffect>();
  let entityLibrary: HGRPEntityLibrary | undefined;
  try {
    entityLibrary = await content.entities();
  } catch (error) {
    console.error('[hgrp] _entities/index.json failed to load', error);
  }
  const resolved = resolveHGRPSkillSpawns(battle, skillIds, mounts, effects, entityLibrary?.file);
  const { spawns } = resolved;
  const sounds = await hgrpCharacterSounds(content, character);
  spawns.library.sounds = sounds?.bank;
  const cameras = loadHGRPSkillCameras(
    content.assets,
    character.label,
    battle,
    skillIds,
    mounts.root,
  );
  const worldWeapons = loadHGRPWorldWeapons(character, battle, mounts, skillIds);
  const visibilitySkips = new Skips();
  const visibility = skillVisibility(battle, skillIds, visibilitySkips);
  const partSkips = new Skips();
  const parts = skillParts(battle, skillIds, model, partSkips);
  for (const [skillId, plays] of parts.effects) {
    const read = plays.flatMap(
      ({ effect, start, end }) => reader.readEffect(effect, start, end) ?? [],
    );
    bySkill.set(skillId, [...(bySkill.get(skillId) ?? []), ...read]);
  }
  const dilationSkips = new Skips();
  const dilations = skillTimeDilations(battle, skillIds, dilationSkips);
  for (const [what, skips] of [
    ['skill effect actions', reader.skips],
    ['skill spawns', resolved.skips],
    ['skill shows / hides', visibilitySkips],
    ['skill mesh groups', partSkips],
    ['skill time dilations', dilationSkips],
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
    sounds,
    effects,
    cameras: await cameras,
    weaponVisibility: hgrpWeaponCastVisibility(battle, skillIds),
    worldWeapons: await worldWeapons,
    ultimateShows,
    visibility,
    parts,
    dilations,
    blackboard: battle.entityBlackboard,
    loads: new Map(),
    entityLibrary,
  };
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
  const hides = entity.tryGetComponent(SkillVisibilityComponent);
  if (hides) hides.bySkill = skills.visibility;
  else {
    entity.addComponent(
      world.createComponent(SkillVisibilityComponent, { bySkill: skills.visibility }),
    );
  }
  const groups = entity.tryGetComponent(SkillPartsComponent);
  if (groups) groups.recreate(skills.parts);
  else entity.addComponent(world.createComponent(SkillPartsComponent, skills.parts));
  const dilation = entity.tryGetComponent(TimeDilationComponent);
  if (dilation) dilation.bySkill = skills.dilations;
  else {
    entity.addComponent(
      world.createComponent(TimeDilationComponent, { bySkill: skills.dilations }),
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
  setHGRPWeaponCastVisibility(character, skills.weaponVisibility);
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
  const { bySkill, mount } = skills.cameras;
  if (cameras) {
    cameras.bySkill = bySkill;
    cameras.mount = mount;
  } else {
    entity.addComponent(world.createComponent(SkillCameraComponent, { bySkill, mount }));
  }
}
