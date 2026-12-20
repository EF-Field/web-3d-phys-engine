import { Physics } from '@physics';
import { GLTF_DEFAULT_MATERIAL, type GLTFMaterial } from '@renderer/assets/GltfModel';
import { MESH_INSTANCE, MESH_INSTANCE_FLOATS } from '@renderer/frame/types';
import { createGltfBox } from '@renderer/geometry/gltfBox';
import { quat } from 'gl-matrix';
import type { BreakableComponent } from '../components/physics/BreakableComponent';
import { LifecycleComponent } from '../components/core/LifecycleComponent';
import { RigidPropsComponent } from '../components/physics/RigidPropsComponent';
import { InstanceRenderComponent } from '../components/rendering/InstanceRenderComponent';
import { ShardsComponent } from '../components/physics/ShardsComponent';
import type { Component } from '../core/ecs/Component';
import type { Entity } from '../core/ecs/Entity';
import type { World } from '../core/ecs/World';
import { type LandedBlow, type PosedShards, shardRotation } from '../systems/physics/shatter';
import type { PropTable } from '../systems/physics/props/protocol';
import { stretchRows, writeRows } from '../systems/physics/props/main/rows';

const MATERIAL: GLTFMaterial = {
  ...GLTF_DEFAULT_MATERIAL,
  metallicFactor: 0,
  roughnessFactor: 0.75,
  materialKey: 'shard_material',
};
// Metres: how far from where a blow lands the shards fly off hardest
const REACH = 0.35;
// Metres: how far off a shard's middle the push that throws it acts, which is what spins it
const OFF_CENTER = 0.01;
// Radians a second
const MOST_SPIN = 25;

/**
 * The shards of `broken`, a body a blow broke, each where the body had it, flying as the blow throws them
 * (Physics.Impact.scatter), as one field of loose props in a world of `unit` units a metre.
 */
export function createShards(
  world: World,
  broken: Entity,
  { pattern, mass, threshold, scatter, energy, density, lifetime }: BreakableComponent,
  posed: PosedShards,
  blow: LandedBlow,
  unit: number,
): Entity {
  const { volumes, colors, halfExtents } = pattern.shards;
  // One scaled to nothing is not there
  const there: number[] = [];
  let volume = 0;
  for (let i = 0; i < posed.count; i++) {
    if (!(volumes[i] * posed.scales[i] > 0)) continue;
    there.push(i);
    volume += volumes[i] * (posed.scales[i] / unit) ** 3;
  }
  const count = there.length;
  const table: PropTable = {
    count,
    positions: new Float32Array(3 * count),
    rotations: new Float32Array(4 * count),
    halfExtents: new Float32Array(3 * count),
    velocities: new Float32Array(3 * count),
    spins: new Float32Array(3 * count),
    masses: new Float32Array(count),
  };
  // Metres, and kilograms by each shard's share of the body
  const centers = new Float32Array(3 * count);
  const shares = new Float32Array(count);
  const rotation = quat.create();
  const tints = new Uint32Array(count);
  there.forEach((i, shard) => {
    const size = posed.scales[i] / unit;
    const own = volumes[i] * size ** 3;
    shares[shard] = (mass * own) / volume;
    table.masses[shard] = density * own;
    for (let k = 0; k < 3; k++) {
      const at = posed.centers[3 * i + k];
      table.positions[3 * shard + k] = at;
      centers[3 * shard + k] = at / unit;
      table.halfExtents[3 * shard + k] = halfExtents[3 * i + k] * size;
    }
    shardRotation(rotation, pattern, posed, i);
    for (let k = 0; k < 4; k++) table.rotations[4 * shard + k] = rotation[k];
    tints[shard] = colors[i];
  });

  const { velocities, spins } = table;
  const random = () => world.replay.random();
  Physics.Impact.scatter(
    velocities,
    { count, centers, masses: shares },
    {
      blow,
      threshold,
      apart: scatter,
      energy: blow.energy ?? energy,
      point: [blow.point[0] / unit, blow.point[1] / unit, blow.point[2] / unit],
      direction: [blow.direction[0], blow.direction[1], blow.direction[2]],
      reach: REACH,
    },
    random,
  );
  for (let shard = 0; shard < count; shard++) {
    const at = 3 * shard;
    const speed = Math.sqrt(
      velocities[at] ** 2 + velocities[at + 1] ** 2 + velocities[at + 2] ** 2,
    );
    const across = Math.cbrt(table.masses[shard] / density);
    const most = Math.min(MOST_SPIN, (6 * speed * OFF_CENTER) / (across * across));
    for (let k = 0; k < 3; k++) {
      spins[at + k] = (2 * random() - 1) * most;
      velocities[at + k] *= unit;
    }
  }

  return createShardField(
    world,
    {
      label: `${broken.getLabel() || broken.id} shards`,
      unit,
      lifetime,
      spentStrike: blow.strike,
      table,
      tints,
    },
    [
      world.createComponent(ShardsComponent, {
        count,
        of: { id: broken.id, label: broken.getLabel() },
        impulse: blow.impulse,
        point: [blow.point[0], blow.point[1], blow.point[2]],
      }),
      world.createComponent(LifecycleComponent, 1000 * lifetime),
    ],
  );
}

export interface ShardFieldProps {
  label: string;
  // World units per metre
  unit: number;
  // Seconds they are there
  lifetime: number;
  // The strike that broke the body they are of: it passes through them
  spentStrike?: number;
  table: PropTable;
  // sRGB, 0xRRGGBB each
  tints: ArrayLike<number>;
}

/** Shards as a field of loose props (RigidPropsComponent), drawn as one instance batch. */
export function createShardField(
  world: World,
  { label, unit, lifetime, spentStrike, table, tints }: ShardFieldProps,
  extra: Component[] = [],
): Entity {
  const records = new Float32Array(MESH_INSTANCE_FLOATS * table.count);
  for (let shard = 0; shard < table.count; shard++) writeShard(records, table, shard, tints[shard]);
  const entity = world.createEntity('object');
  entity.setLabel(label);
  entity.addComponent(
    world.createComponent(RigidPropsComponent, {
      unit,
      kinds: [{ id: 'shard', halfExtents: [1, 1, 1], mass: 1, air: 'body', material: MATERIAL }],
      props: [],
      table,
      spentStrike,
      modules: { motion: 'box', lifetime },
    }),
  );
  entity.addComponent(
    world.createComponent(InstanceRenderComponent, {
      batches: [
        {
          batchKey: `shards:${entity.numericId}`,
          entityId: entity.numericId,
          // A box of a metre's half extents, which each shard's own make its own
          geometryId: `rigidProp:box:${unit},${unit},${unit}`,
          geometryData: createGltfBox([unit, unit, unit]),
          materialKey: MATERIAL.materialKey,
          material: MATERIAL,
          tinted: true,
          records: { kind: 'upload', count: table.count, data: records },
        },
      ],
    }),
  );
  for (const component of extra) entity.addComponent(component);
  world.addEntity(entity);
  return entity;
}

const POSE = new Float32Array(7);

// What draws a shard where the body had it; PropWorldSystem writes its poses from then on
function writeShard(
  records: Float32Array,
  { positions, rotations, halfExtents }: PropTable,
  shard: number,
  color: number,
): void {
  const at = MESH_INSTANCE_FLOATS * shard;
  const row = at + MESH_INSTANCE.row0;
  for (let k = 0; k < 3; k++) POSE[k] = positions[3 * shard + k];
  for (let k = 0; k < 4; k++) POSE[3 + k] = rotations[4 * shard + k];
  writeRows(records, row, POSE, 0, 1);
  stretchRows(records, row, halfExtents, 3 * shard);
  // No atlas cell, and its colour
  records[at + MESH_INSTANCE.params] = -1;
  records[at + MESH_INSTANCE.params + 1] = color;
}
