import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { MeshRenderComponent } from '@ecs/components/rendering/render/MeshRenderComponent';
import type { WanderProps } from '@ecs/components/movement/WanderComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { BreakableComponent } from '@ecs/components/physics/BreakableComponent';
import type { BreakOptions } from '@ecs/entities/breakable';
import { takeCharacterControl } from '@ecs/entities/controlledCharacter';
import { preloadEntities } from '@ecs/systems/rendering/preload';
import { ShatterSystem } from '@ecs/systems/physics/ShatterSystem';
import type { Vec3 } from '@ecs/types/types';
import { applyHGRPClipCloth } from '@hgrp/prefabs/animator';
import { hgrpCharacterBreakable, makeHGRPBreakable } from '@hgrp/prefabs/breakable';
import { HGRPCharacter, type HGRPLoadProgress, hasHGRPAvatar } from '@hgrp/prefabs/character';
import { type HGRPEnemyLibrary, hgrpEnemyBreakable, roamHGRPEnemy } from '@hgrp/prefabs/enemies';
import { loadHGRPLibraryModel } from '@hgrp/prefabs/libraryModel';
import { loadHGRPCharacter, unloadHGRPCharacter } from '@hgrp/prefabs/lifecycle';
import { LOCOMOTION_STAND } from '@hgrp/readers/locomotion';
import type { ParamSchema, ParamValues } from '@renderer/params/schema';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import { gameText, type Text } from '../../ui/i18n/text';
import { hgrpAir, setHGRPAir } from './air';
import {
  hgrpCharacterName,
  hgrpContent,
  hgrpOnStage,
  hgrpStage,
  type HGRPStageCharacter,
  notifyLoadProgress,
} from './characters';
import { hgrpBodyTypeOf, hgrpBodyTypes, loadHGRPLocomotion } from './control';
import { hgrpLightRig } from './lightPage';
import { createHGRPObject, HGRP_OBJECTS, type HGRPObject } from './objects';
import { hgrpFocus, hgrpGroundAhead, hgrpGroundUnder } from './props';

// Enemies to break: the set's enemies, or its characters, going about on their own near where they
// were put, or plain things standing there (objects.ts), each breaking into shards under a blow past its threshold and, when asked to, coming
// back after a while. They are no part of the roster: the row, the squad and the camera leave them alone.

export const ENEMY_PARAMS = {
  // Centimetres: the edge of a cube as large as a shard is; how many there are follows from the body
  shardSize: { type: 'f32', default: 2.5, min: 1, max: 30, step: 0.5 },
  // Shards on the stage at once, and so of one body: a larger one breaks into larger shards, and
  // the bodies broken first make room
  mostShards: { type: 'f32', default: 30000, min: 1000, max: 200000, step: 1000 },
  // N·s; a body of 60 kg takes 180 to be knocked to 3 m/s
  threshold: { type: 'f32', default: 180, min: 10, max: 2000, step: 10 },
  // The share of a blow's energy past the threshold that throws the shards apart: a light blade at
  // a swing's speed carries ten kilojoules, and all of it would blow the figure away in a few frames
  scatter: { type: 'f32', default: 0.15, min: 0, max: 1, step: 0.05 },
  // J/kg let go within a broken enemy, whatever the blow: 200 throws its shards out at 20 m/s
  energy: { type: 'f32', default: 200, min: 0, max: 2000, step: 10 },
  // kg/m³ of the loose shards: the lighter, the sooner the air stops them
  shardDensity: { type: 'f32', default: 50, min: 5, max: 1000, step: 5 },
  // Seconds until the last of the shards is gone: they go one by one over the end of it
  shardLife: { type: 'f32', default: 6, min: 2, max: 60, step: 1 },
  // Metres from its place it goes about within
  roam: { type: 'f32', default: 5, min: 0, max: 20, step: 0.5 },
  respawn: { type: 'bool', default: true },
} as const satisfies ParamSchema;

export type EnemySettings = ParamValues<typeof ENEMY_PARAMS>;

// Metres: how far ahead of the view the first is put, and how far apart the others stand about that
// place, both between their bodies
const AHEAD = 3;
const APART = 1.5;
// The share of its longer ways an enemy of the set runs
const RUNS = 0.4;
// Radians between one and the next about the place: the golden angle keeps any number apart
const TURN = Math.PI * (3 - Math.sqrt(5));
// Seconds it stands between two walks, and from breaking to coming back
const REST: [number, number] = [0.5, 2.5];
const BACK_AFTER = 4;

/** A model an enemy can take. */
export interface HGRPEnemyModel {
  id: string;
  name: Text;
  // Metres, of the set's enemies
  height?: number;
}

interface EnemyModel extends HGRPEnemyModel {
  // The model to keep loaded while its body is away
  assetId?: string;
  // Its body reports its load
  reports: boolean;
  // Metres about its middle its body takes
  radius: number;
  // A body of its own for one enemy
  body(): EnemyBody;
}

interface EnemyBody {
  // Loads it, telling `report`, and sets it going about `wander` from `home`, still hidden;
  // undefined when `gone` turned true meanwhile, nothing of it left in the world then
  enter(
    world: World,
    home: Vec3,
    wander: WanderProps,
    breaks: BreakOptions,
    gone: () => boolean,
    report?: LoadReport,
  ): Promise<Entity | undefined>;
  // Takes it off the world; nothing once it is off
  leave(world: World): void;
  // It was taken off the world by something else
  lost(): void;
}

interface Enemy {
  model: EnemyModel;
  body: EnemyBody;
  settings: EnemySettings;
  home: Vec3;
  // While it is about
  entity?: Entity;
  entering: boolean;
  removed: boolean;
  returning?: ReturnType<typeof setTimeout>;
}

type LoadReport = (progress: HGRPLoadProgress) => void;

export interface HGRPEnemyLoad {
  assetId: string;
  name: Text;
  progress: HGRPLoadProgress;
}

const enemies: Enemy[] = [];
// The models being loaded, by asset id. One is listed until its load ends, its enemy taken away
// or not: a load is not cut short
const loads = new Map<string, HGRPEnemyLoad>();
// Enemies broken since the page opened
let broken = 0;
const listeners = new Set<() => void>();

export function onHGRPEnemiesChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit(): void {
  for (const listener of listeners) listener();
}

export interface EnemyCounts {
  count: number;
  // Loading, or broken and not back yet
  away: number;
  // How many times one was broken
  broken: number;
  // What the last one put on the stage breaks into
  shards: number;
}

/** The models loading for an enemy; onHGRPLoadProgress hears them change. */
export function hgrpEnemyLoads(): HGRPEnemyLoad[] {
  return [...loads.values()];
}

// Lists the load of `model` while `load` runs, from the start: what comes before the first bytes
// is waited for as well. A model that is loaded, or listed by another enemy, is not listed
async function listed(model: EnemyModel, load: (report?: LoadReport) => Promise<void>) {
  const { assetId, name, reports } = model;
  if (
    !reports ||
    assetId === undefined ||
    loads.has(assetId) ||
    assetRegistry.getAssetDescriptor(assetId)
  ) {
    return load();
  }
  const report: LoadReport = (progress) => {
    loads.set(assetId, { assetId, name, progress });
    notifyLoadProgress();
  };
  report({ phase: 'download', loaded: 0, total: 0, files: 0, filesDone: 0 });
  try {
    await load(report);
  } finally {
    loads.delete(assetId);
    notifyLoadProgress();
  }
}

/** The entities of the enemies about. */
export function hgrpEnemyEntities(): Entity[] {
  return enemies.flatMap(({ entity }) => (entity ? [entity] : []));
}

/** The enemies on the stage, counted. */
export function hgrpEnemies(): EnemyCounts {
  const there = enemies.filter(({ entity }) => entity);
  const last = there.at(-1)?.entity?.tryGetComponent(BreakableComponent);
  return {
    count: enemies.length,
    away: enemies.length - there.length,
    broken,
    shards: last?.pattern.shards.count ?? 0,
  };
}

// The set's enemies, once its index is read
let library: HGRPEnemyLibrary | undefined;
let reading: Promise<void> | undefined;

/** Reads which enemies the set has; hgrpEnemyModels lists them from then on. */
export function readHGRPEnemies(): Promise<void> {
  reading ??= hgrpContent()
    .enemies()
    .then((read) => {
      library = read;
      emit();
    })
    .catch((error: unknown) => {
      reading = undefined;
      console.error('[hgrp] enemies:', error);
    });
  return reading;
}

function enemyModels(): EnemyModel[] {
  const own = Object.entries(library?.enemies ?? {}).map(
    ([id, { name, capsule, scale, height }]): EnemyModel => ({
      id,
      name: gameText(name),
      height,
      assetId: library!.source(id).assetId,
      reports: true,
      radius: capsule.radius * scale,
      body: () => ownBody(id),
    }),
  );
  own.sort((a, b) => a.height! - b.height!);
  return [...own, ...HGRP_OBJECTS.map(objectModel), ...standIns().map(characterModel)];
}

/** The models an enemy can take: the set's enemies from the smallest up, plain things, then the characters that can stand in. */
export function hgrpEnemyModels(): HGRPEnemyModel[] {
  return enemyModels().map(({ id, name, height }) => ({ id, name, height }));
}

// The roster's characters that can walk by themselves
function standIns(): HGRPStageCharacter[] {
  return hgrpStage.characters.filter(
    (character) =>
      hasHGRPAvatar(character) &&
      character.source.battlePath !== undefined &&
      hgrpBodyTypes(character).length > 0,
  );
}

/** The model the next enemy takes unless another is chosen. */
export function hgrpDefaultEnemy(): string | undefined {
  const own = library && Object.keys(library.enemies)[0];
  const characters = standIns();
  // A character on stage costs no new load
  return own ?? (characters.find(hgrpOnStage) ?? characters[0])?.label;
}

/**
 * Puts an enemy with the model `id` ahead of the view. It takes momentum to break it, so this
 * turns the simulated physics on.
 */
export async function addHGRPEnemy(
  world: World,
  id: string,
  settings: EnemySettings,
): Promise<void> {
  await readHGRPEnemies();
  const model = enemyModels().find((candidate) => candidate.id === id);
  if (!model) throw new Error(`[hgrp] no enemy has the model ${id}`);
  const unit = hgrpStage.globalScale;
  const center = hgrpGroundAhead(world, AHEAD + model.radius, unit) ?? hgrpFocus(world);
  const widest = Math.max(model.radius, ...enemies.map((enemy) => enemy.model.radius));
  const out = (APART + widest) * Math.sqrt(enemies.length) * unit;
  const angle = TURN * enemies.length;
  const enemy: Enemy = {
    model,
    body: model.body(),
    settings: { ...settings },
    home: hgrpGroundUnder(
      world,
      [center[0] + out * Math.cos(angle), center[1], center[2] + out * Math.sin(angle)],
      unit,
    ),
    entering: false,
    removed: false,
  };
  enemies.push(enemy);
  const shatter = world.getSystem<ShatterSystem>(ShatterSystem.systemName, Infinity);
  if (shatter) shatter.mostShards = settings.mostShards;
  // Its model stays while it is away, so it comes back without a load
  if (model.assetId !== undefined) assetRegistry.acquire(model.assetId);
  emit();
  await listed(model, async (report) => {
    if (!hgrpAir().airMomentum) await setHGRPAir(world, 'airMomentum', true);
    await enter(world, enemy, report);
  });
}

/** Takes every enemy away. */
export function removeHGRPEnemies(world: World): void {
  for (const enemy of enemies.splice(0)) {
    enemy.removed = true;
    clearTimeout(enemy.returning);
    if (enemy.model.assetId !== undefined) assetRegistry.release(enemy.model.assetId);
    // A load is not cut short: what it builds goes once it is done (EnemyBody.enter)
    if (!enemy.entering) enemy.body.leave(world);
  }
  emit();
}

async function enter(world: World, enemy: Enemy, report?: LoadReport): Promise<void> {
  const { model, body, settings, home } = enemy;
  if (enemy.removed) return;
  enemy.entering = true;
  try {
    const entity = await body.enter(
      world,
      home,
      {
        home: [home[0], home[2]],
        radius: settings.roam * hgrpStage.globalScale,
        rest: REST,
        runs: RUNS,
      },
      {
        size: settings.shardSize / 100,
        most: settings.mostShards,
        threshold: settings.threshold,
        scatter: settings.scatter,
        energy: settings.energy,
        density: settings.shardDensity,
        lifetime: settings.shardLife,
      },
      () => enemy.removed,
      report,
    );
    if (!entity) return;
    enemy.entity = entity;
    entity.getComponent<MeshRenderComponent>(MeshRenderComponent.componentName).visible = true;
    // Taken off the world by a blow (ShatterSystem), not by removeHGRPEnemies
    entity.onRemoved(() => {
      enemy.entity = undefined;
      if (enemy.removed) return;
      broken++;
      body.lost();
      if (settings.respawn) {
        enemy.returning = setTimeout(() => void enter(world, enemy), 1000 * BACK_AFTER);
      } else {
        forget(enemy);
      }
      emit();
    });
  } catch (error) {
    body.leave(world);
    // Taken away while it loaded: what it was loading for is gone
    if (enemy.removed) return;
    forget(enemy);
    console.error(`[hgrp] enemy ${model.id}:`, error);
  } finally {
    enemy.entering = false;
  }
  emit();
}

function forget(enemy: Enemy): void {
  const index = enemies.indexOf(enemy);
  if (index < 0) return;
  enemies.splice(index, 1);
  enemy.removed = true;
  if (enemy.model.assetId !== undefined) assetRegistry.release(enemy.model.assetId);
}

// One of the set's enemies
function ownBody(id: string): EnemyBody {
  let entity: Entity | undefined;
  const leave = (world: World) => {
    if (entity) world.removeEntity(entity);
    entity = undefined;
  };
  return {
    leave,
    lost: () => (entity = undefined),
    async enter(world, home, wander, breaks, gone, report) {
      const source = library!.source(id);
      const { movement } = await hgrpContent().gameplaySettings();
      entity = await loadHGRPLibraryModel(world, source, report);
      await Promise.all([
        makeHGRPBreakable(world, hgrpEnemyBreakable(source, entity), breaks),
        preloadEntities([entity]),
      ]);
      if (gone()) {
        leave(world);
        return undefined;
      }
      const scale = source.row.scale * hgrpStage.globalScale;
      const transform = entity.getComponent<Transform3DComponent>(
        Transform3DComponent.componentName,
      );
      transform.setScale([scale, scale, scale]);
      transform.setPosition([home[0], home[1], home[2]]);
      roamHGRPEnemy(world, entity, source, movement, wander);
      return entity;
    },
  };
}

// A plain thing: it stays where it stands
function objectModel(object: HGRPObject): EnemyModel {
  return {
    id: object.id,
    name: object.name,
    assetId: 'file' in object.source ? object.id : undefined,
    reports: false,
    radius: 0.7,
    body: () => objectBody(object),
  };
}

function objectBody(object: HGRPObject): EnemyBody {
  let entity: Entity | undefined;
  const leave = (world: World) => {
    if (entity) world.removeEntity(entity);
    entity = undefined;
  };
  return {
    leave,
    lost: () => (entity = undefined),
    async enter(world, home, _wander, breaks, gone) {
      entity = await createHGRPObject(world, object, home, breaks, hgrpStage.globalScale);
      if (!gone()) return entity;
      leave(world);
      return undefined;
    },
  };
}

function characterModel(model: HGRPStageCharacter): EnemyModel {
  return {
    id: model.label,
    name: hgrpCharacterName(model),
    assetId: model.assetId,
    reports: true,
    radius: 0.35,
    body: () => characterBody(model),
  };
}

// One of the characters, with its body type's locomotion
function characterBody({ assetId, label, source }: HGRPStageCharacter): EnemyBody {
  const character = new HGRPCharacter({ assetId, label, source, maxPotential: false });
  return {
    leave: (world) => unloadHGRPCharacter(world, character),
    lost: () => character.reset(),
    async enter(world, home, wander, breaks, gone, report) {
      const bodyType = await hgrpBodyTypeOf(character);
      const stand = source.clips.find(
        ({ folder, use }) =>
          folder === `_common/${bodyType}` &&
          use?.kind === 'locomotion' &&
          use.slot === LOCOMOTION_STAND,
      );
      await loadHGRPCharacter(world, hgrpContent(), character, {
        flags: { maxPotential: false },
        refined: false,
        lightScreen: hgrpLightRig.page,
        weaveCloth: true,
        clip: stand?.name,
        onProgress: () => character.loadProgress && report?.(character.loadProgress),
      });
      const [{ byName, set, pivot, body, movement }] = await Promise.all([
        loadHGRPLocomotion(character, bodyType),
        makeHGRPBreakable(world, hgrpCharacterBreakable(character), breaks),
      ]);
      const { entity } = character;
      if (gone() || !entity) {
        unloadHGRPCharacter(world, character);
        return undefined;
      }
      const unit = hgrpStage.globalScale;
      const transform = entity.getComponent<Transform3DComponent>(
        Transform3DComponent.componentName,
      );
      transform.setScale([unit, unit, unit]);
      transform.setPosition([
        home[0] - unit * pivot[0],
        home[1] - unit * pivot[1],
        home[2] - unit * pivot[2],
      ]);
      takeCharacterControl(world, entity, {
        name: `enemy ${bodyType}`,
        set,
        clip: (name) => {
          const clip = byName.get(name);
          if (!clip) throw new Error(`[hgrp] ${label}: ${name} did not load`);
          return clip;
        },
        pivot,
        body,
        movement,
        wander,
      });
      applyHGRPClipCloth(character);
      return entity;
    },
  };
}
