import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { RigidPropsComponent } from '@ecs/components/physics/RigidPropsComponent';
import { ShardsComponent } from '@ecs/components/physics/ShardsComponent';
import { BreakableComponent } from '@ecs/components/physics/BreakableComponent';
import { SkeletonComponent } from '@ecs/components/rendering/SkeletonComponent';
import { poseShards } from '@ecs/systems/physics/shatter';
import { mat4 } from 'gl-matrix';
import { WanderComponent } from '@ecs/components/movement/WanderComponent';
import { dealAction, WorldActionsComponent } from '@ecs/components/physics/WorldActionsComponent';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { World } from '@ecs/core/ecs/World';
import { paramDefaults } from '@renderer/params/schema';
// The page shell: the canvas sizes itself to the body, which an unstyled page lets grow with it
import '../../../boot.css';
import { bootApp } from '../../../app/boot';
import { createHGRPStage, HGRP_CAMERA, hgrpRendererExtensions } from '..';
import { HGRP_OBJECTS } from '../objects';
import { addHGRPEnemy, ENEMY_PARAMS, hgrpEnemies, removeHGRPEnemies } from '../enemies';

// An enemy with a character's model, then each of the set's enemies, put on the stage: it walks about by itself, a blow under its threshold
// leaves it whole, one past it leaves its shards, as many as asked for, in its place; and it comes
// back.
const manifest = await fetch(import.meta.env.VITE_HGRP_MANIFEST).then(
  (response) => (response.ok ? response.json() : undefined),
  () => undefined,
);
// HGRP_CHARACTERS=pelica runs it with that character's model
const label = import.meta.env.HGRP_CHARACTERS?.split(',').find(Boolean) ?? 'laevat';
const present = Object.keys(manifest?.files ?? {}).some((file) =>
  file.endsWith(`${label}/preset.json`),
);

const SHARDS = 2000;
const wait = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

const own = Object.keys(manifest?.files ?? {}).flatMap(
  (file) => /^_enemies\/([^/]+)\/preset\.json$/.exec(file)?.[1] ?? [],
);

describe.skipIf(!present)('an enemy', () => {
  let world: World;
  const errors: unknown[][] = [];

  beforeAll(async () => {
    vi.spyOn(console, 'error').mockImplementation((...args) => void errors.push(args));
    const game = await bootApp({
      stage: (world, workers) => createHGRPStage(world, () => undefined, workers),
      camera: HGRP_CAMERA,
      coordinate: false,
      targetIndicator: false,
      cameraShortcuts: false,
      rendererExtensions: hgrpRendererExtensions(),
    });
    world = game.getWorld();
    await window.hgrp!.ready;
  });

  afterAll(() => vi.restoreAllMocks());

  const walking = () => world.getEntitiesWithComponents([BreakableComponent])[0];
  const placeOf = () => [
    ...walking().getComponent<Transform3DComponent>(Transform3DComponent.componentName).position,
  ];
  const shards = () => world.getEntitiesWithComponents([ShardsComponent]);

  // A blade of 20 kg crossing the enemy at `speed` m/s: through `at`, its chest unless given
  function strike(speed: number, at?: readonly number[]) {
    const actions = world
      .getEntitiesWithComponents([WorldActionsComponent])[0]
      .getComponent<WorldActionsComponent>(WorldActionsComponent.componentName);
    const { unit } = actions;
    const [px, py, pz] = placeOf();
    const [x, h, z] = at ?? [px, py + 1.1 * unit, pz];
    const dt = 1 / 60;
    const half = (speed * dt * unit) / 2;
    dealAction(actions, {
      kind: 'sweep',
      strike: 1e6 + actions.serial,
      mass: 20,
      tier: 'attack',
      before: [x - half, h, z - unit, x - half, h, z + unit],
      from: [x + half, h, z - unit],
      to: [x + half, h, z + unit],
      radius: 0.15 * unit,
      dt,
    });
  }

  // The same through the shard nearest its middle: a body may be hollow there, and a blade pass it
  function strikeMiddle(speed: number) {
    const entity = walking();
    const transform = entity.getComponent<Transform3DComponent>(Transform3DComponent.componentName);
    const { pattern } = entity.getComponent<BreakableComponent>(BreakableComponent.componentName);
    const { centers, count } = poseShards(
      pattern,
      transform.getWorldMatrix(mat4.create()),
      entity.tryGetComponent(SkeletonComponent)?.worldMatrices,
    );
    const middle = [0, 0, 0];
    for (let i = 0; i < 3 * count; i++) middle[i % 3] += centers[i] / count;
    let at = middle;
    let nearest = Infinity;
    for (let i = 0; i < count; i++) {
      const center = [...centers.subarray(3 * i, 3 * i + 3)];
      const distance = Math.hypot(...center.map((value, k) => value - middle[k]));
      if (distance >= nearest) continue;
      nearest = distance;
      at = center;
    }
    strike(speed, at);
  }

  it('wanders, breaks past its threshold into the shards asked for, and comes back', async () => {
    await addHGRPEnemy(world, label, { ...paramDefaults(ENEMY_PARAMS), mostShards: SHARDS });
    expect(hgrpEnemies()).toMatchObject({ count: 1, away: 0, broken: 0 });
    const from = placeOf();
    let farthest = 0;
    for (let t = 0; t < 8; t += 0.25) {
      await wait(0.25);
      const at = placeOf();
      farthest = Math.max(farthest, Math.hypot(at[0] - from[0], at[2] - from[2]));
    }
    expect(farthest).toBeGreaterThan(0.5);

    strike(5);
    await wait(0.3);
    expect(hgrpEnemies().broken).toBe(0);
    strike(25);
    await wait(0.3);
    expect(hgrpEnemies().broken).toBe(1);
    expect(shards()).toHaveLength(1);
    const field = shards()[0].getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
    expect(field.count).toBeGreaterThan(0.9 * SHARDS);
    expect(field.count).toBeLessThanOrEqual(SHARDS);

    await wait(6);
    expect(hgrpEnemies()).toMatchObject({ count: 1, away: 0, broken: 1 });
    expect(walking()).toBeDefined();
    removeHGRPEnemies(world);
    expect(hgrpEnemies().count).toBe(0);
    expect(walking()).toBeUndefined();
    expect(errors).toEqual([]);
  });

  it.each(HGRP_OBJECTS.map(({ id }) => id))('%s stands and breaks', async (id) => {
    await addHGRPEnemy(world, id, { ...paramDefaults(ENEMY_PARAMS), mostShards: SHARDS });
    expect(errors).toEqual([]);
    const before = hgrpEnemies().broken;
    const from = placeOf();
    await wait(1);
    expect(placeOf()).toEqual(from);
    strikeMiddle(2);
    await wait(0.3);
    expect(hgrpEnemies().broken).toBe(before);
    strikeMiddle(25);
    await wait(0.3);
    expect(hgrpEnemies().broken).toBe(before + 1);
    expect(shards().length).toBeGreaterThan(0);
    removeHGRPEnemies(world);
    expect(errors).toEqual([]);
  });

  it.each(own)('%s goes about and breaks', async (id) => {
    await addHGRPEnemy(world, id, { ...paramDefaults(ENEMY_PARAMS), mostShards: SHARDS });
    expect(errors).toEqual([]);
    const before = hgrpEnemies().broken;
    const from = placeOf();
    const roams = walking().hasComponent(WanderComponent.componentName);
    let farthest = 0;
    for (let t = 0; t < (roams ? 8 : 1) && farthest <= 0.5; t += 0.25) {
      await wait(0.25);
      const at = placeOf();
      farthest = Math.max(farthest, Math.hypot(at[0] - from[0], at[2] - from[2]));
    }
    if (roams) {
      expect(farthest).toBeGreaterThan(0.5);
    } else {
      expect(farthest).toBeLessThan(0.1);
    }
    strikeMiddle(25);
    await wait(0.3);
    expect(hgrpEnemies().broken).toBe(before + 1);
    expect(shards().length).toBeGreaterThan(0);
    removeHGRPEnemies(world);
    expect(errors).toEqual([]);
  });
});
