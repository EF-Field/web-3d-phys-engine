import { clipMotionWay } from '@animation/clip/motion';
import { type AnimProgram, compileAnimGraph } from '@animation/graph/program';
import type { MovementTuning } from '@ecs/components/movement/CharacterMovementComponent';
import type { WanderAct, WanderProps } from '@ecs/components/movement/WanderComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { roam, roamGraph } from '@ecs/entities/roamer';
import { type ByteSource, readJson } from '@renderer/assets/download';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import type { HGRPAssetSet } from '../assets/assetSet';
import {
  HGRP_ENEMY_LIBRARY_SCHEMA_VERSION,
  type HGRPEnemyLibraryFile,
  type HGRPEnemyRow,
} from '../formats/enemies';
import type { HGRPMovementSettings } from '../formats/gameplaySettings';
import { HGRP_ENEMY_DENSITY } from '../physique/data';
import { hgrpMovementTuning } from '../readers/movement';
import type { HGRPBreakable } from './breakable';
import type { HGRPLibraryModel } from './libraryModel';

// The set's enemies (`_enemies/`, formats/enemies.ts): models on skeletons of their own, so they go
// about on their own clips (ecs `roam`) and take no character's.

export interface HGRPEnemyLibrary {
  readonly enemies: Readonly<Record<string, HGRPEnemyRow>>;
  /** What enemy `id` is loaded from. */
  source(id: string): HGRPEnemySource;
}

type EnemyGait = 'stand' | 'walk' | 'run';

// Its clips are named: its loops by what they are, its moves by their own names
export interface HGRPEnemySource extends HGRPLibraryModel {
  row: HGRPEnemyRow;
}

// A move's name in the enemy's clips and its graph: its file's
const moveName = (path: string) => path.slice(path.lastIndexOf('/') + 1, path.lastIndexOf('.'));

// The graphs by the clips an enemy goes about with, shared by every enemy with the same
const graphs = new Map<string, AnimProgram>();

function graphOf(walk: EnemyGait, run: EnemyGait, { acts, flinches }: HGRPEnemyRow): AnimProgram {
  const moves = { acts: acts.map(moveName), flinches: flinches.flat().map(moveName) };
  const key = JSON.stringify([walk, run, moves]);
  let graph = graphs.get(key);
  if (!graph) {
    graph = compileAnimGraph(roamGraph({ stand: 'stand', walk, run, ...moves }));
    graphs.set(key, graph);
  }
  return graph;
}

/** The set's enemies; undefined when the set has none or they are from another cook. */
export async function openHGRPEnemyLibrary(
  assets: HGRPAssetSet,
): Promise<HGRPEnemyLibrary | undefined> {
  const index = assets.file('_enemies/index.json');
  if (!index) return undefined;
  const file = await readJson<HGRPEnemyLibraryFile>(index);
  if (file.schemaVersion !== HGRP_ENEMY_LIBRARY_SCHEMA_VERSION) {
    console.warn(
      `[hgrp] _enemies/index.json schema ${file.schemaVersion}, expected ` +
        `${HGRP_ENEMY_LIBRARY_SCHEMA_VERSION} (re-run hgrp-cook convert --enemies-only); ` +
        'there are no enemies',
    );
    return undefined;
  }
  const textures: Record<string, ByteSource> = {};
  for (const [path, source] of assets.filesOf('enemyTexture')) {
    textures[path.split('/').pop()!] = source;
  }
  const fileOf = (path: string): ByteSource => {
    const source = assets.file(`_enemies/${path}`);
    if (!source) throw new Error(`[hgrp] _enemies/${path} is not in the asset set`);
    return source;
  };
  return {
    enemies: file.enemies,
    source(id) {
      const row = file.enemies[id];
      if (!row) throw new Error(`[hgrp] enemy ${id} is not in _enemies/index.json`);
      return {
        id,
        assetId: `_enemies/${id}`,
        row,
        model: fileOf(row.model),
        preset: fileOf(row.preset),
        avatar:
          row.avatar && row.avatarBinding
            ? { file: fileOf(row.avatar), binding: fileOf(row.avatarBinding) }
            : undefined,
        clips: [
          { name: 'stand', source: fileOf(row.stand) },
          ...(['walk', 'run'] as const).flatMap((name) => {
            const gait = row[name];
            return gait ? [{ name, source: fileOf(gait.clip) }] : [];
          }),
          ...[...new Set([...row.acts, ...row.flinches.flat()])].map((path) => ({
            name: moveName(path),
            source: fileOf(path),
          })),
        ],
        textures,
      };
    },
  };
}

/** The enemy as what breaks (makeHGRPBreakable). */
export function hgrpEnemyBreakable(
  { assetId, preset, textures, row }: HGRPEnemySource,
  entity: Entity,
): HGRPBreakable {
  return {
    entity,
    assetId,
    preset,
    textures,
    mass: { density: HGRP_ENEMY_DENSITY },
    scale: row.scale,
  };
}

/**
 * Sets an enemy going about on its own from where it stands, at its own speeds, one with a single
 * gait always in that, and doing its moves between walks; how it gathers speed and turns is the
 * characters' (`settings`). One that has no gait stays where it stands. Its model's origin is the ground under it.
 */
export function roamHGRPEnemy(
  world: World,
  entity: Entity,
  { row, assetId }: HGRPEnemySource,
  settings: HGRPMovementSettings,
  wander: WanderProps,
): void {
  // Movement is in the model's units, the speeds as drawn
  const slow = row.walk ? 'walk' : 'run';
  const fast = row.run ? 'run' : 'walk';
  const moves = row[slow] !== undefined;
  const walk = (row[slow]?.speed ?? 0) / row.scale;
  const run = (row[fast]?.speed ?? 0) / row.scale;
  const movement: MovementTuning = {
    ...hgrpMovementTuning(settings, undefined, { follower: false }),
    gaitSpeeds: { walk, run, sprint: run },
    jumpHeight: 0,
  };
  const model = assetRegistry.getAssetDescriptor<'gltf'>(assetId)?.rawData as GLTFModel | undefined;
  const moveOf = (path: string): WanderAct => {
    const trigger = moveName(path);
    const clip = model?.animations?.find(({ name }) => name === trigger);
    if (!clip) throw new Error(`[hgrp] ${assetId} has no clip ${trigger}`);
    const [x, , z] = clipMotionWay(clip);
    return { trigger, seconds: clip.duration, travel: [x, z] };
  };
  roam(world, entity, {
    program: moves ? graphOf(slow, fast, row) : graphOf('stand', 'stand', row),
    body: row.capsule,
    movement,
    wander: moves ? { ...wander, acts: row.acts.map(moveOf) } : undefined,
    flinches: row.flinches.length > 0 ? row.flinches.map((level) => level.map(moveOf)) : undefined,
  });
}
