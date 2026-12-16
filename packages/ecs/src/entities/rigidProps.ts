import { quat } from 'gl-matrix';
import { uniformFloat64 } from 'pure-rand/distribution/uniformFloat64';
import { uniformInt } from 'pure-rand/distribution/uniformInt';
import { mersenne } from 'pure-rand/generator/mersenne';
import type { RandomGenerator } from 'pure-rand/types/RandomGenerator';
import { createGltfBox } from '@renderer/geometry/gltfBox';
import { createGltfGrid } from '@renderer/geometry/gltfGrid';
import { MESH_INSTANCE, MESH_INSTANCE_FLOATS, type InstanceBatch } from '@renderer/frame/types';
import {
  type RigidProp,
  type RigidPropKind,
  RigidPropsComponent,
} from '../components/physics/RigidPropsComponent';
import { InstanceRenderComponent } from '../components/rendering/InstanceRenderComponent';
import type { Component } from '../core/ecs/Component';
import type { Entity } from '../core/ecs/Entity';
import type { World } from '../core/ecs/World';
import { writeRows } from '../systems/physics/props/main/rows';
import type { PropWorldSystem } from '../systems/physics/props/main/PropWorldSystem';
import type { Vec3 } from '../types/types';

export interface RigidPropsFieldProps {
  label: string;
  // World units per metre
  unit: number;
  kinds: RigidPropKind[];
  props: RigidProp[];
}

/**
 * A field of loose props (RigidPropsComponent): the collision world gives each a dynamic body,
 * PropDynamicsSystem moves them and writes their poses into the batches made here, one a kind.
 */
export function createRigidProps(
  world: World,
  props: RigidPropsFieldProps,
  // Further components of the field's entity (a PropEmitterComponent)
  extra: Component[] = [],
): Entity {
  const entity = world.createEntity('object');
  entity.setLabel(props.label);
  const field = world.createComponent(RigidPropsComponent, props) as RigidPropsComponent;
  const counts = field.counts();
  const live = field.liveCounts();
  const batches: InstanceBatch[] = props.kinds.map((kind, k) => {
    const halfExtents: Vec3 = [
      kind.halfExtents[0] * props.unit,
      kind.halfExtents[1] * props.unit,
      kind.halfExtents[2] * props.unit,
    ];
    const shaped = kind.material.materialType === 'procedural';
    return {
      batchKey: `rigidProps:${entity.numericId}:${k}`,
      entityId: entity.numericId,
      geometryId: shaped
        ? 'rigidProp:grid:6x6'
        : `rigidProp:box:${halfExtents[0]},${halfExtents[1]},${halfExtents[2]}`,
      // A shape's square is the unit grid, scaled by the pose (RigidPropsComponent.drawScale)
      geometryData: shaped ? createGltfGrid(6, 6) : createGltfBox(halfExtents),
      materialKey: kind.material.materialKey,
      material: kind.material,
      records: {
        kind: 'upload',
        count: live[k],
        data: new Float32Array(counts[k] * MESH_INSTANCE_FLOATS),
      },
    };
  });
  // The records' params stay as written here: PropDynamicsSystem writes the poses alone, over
  // those each prop enters the world at
  const pose = new Float32Array(7);
  props.props.forEach((prop, i) => {
    const { records } = batches[prop.kind];
    if (records.kind !== 'upload') return;
    const shaped = props.kinds[prop.kind].material.materialType === 'procedural';
    const at = field.slots[i] * MESH_INSTANCE_FLOATS;
    records.data[at + MESH_INSTANCE.params] = shaped ? (prop.seed ?? 0) : -1;
    if (prop.dormant) return;
    pose.set(prop.position);
    pose.set(prop.rotation, 3);
    writeRows(records.data, at + MESH_INSTANCE.row0, pose, 0, field.drawScale(i));
  });
  entity.addComponent(field);
  entity.addComponent(world.createComponent(InstanceRenderComponent, { batches }));
  for (const component of extra) entity.addComponent(component);
  world.addEntity(entity);
  return entity;
}

export interface ScatterProps {
  // World units: the disc's center on the ground and its radius; props drop from `height` above
  center: Vec3;
  radius: number;
  height: number;
  // How many of each kind
  counts: number[];
  seed: number;
}

/** Props of each kind laid at random over a disc, at random headings and tilts, to drop. */
export function scatterProps(props: ScatterProps): RigidProp[] {
  const generator = mersenne(props.seed);
  const next = () => uniformFloat64(generator);
  const out: RigidProp[] = [];
  const rotation = quat.create();
  props.counts.forEach((count, kind) => {
    for (let i = 0; i < count; i++) {
      // Uniform over the disc's area
      const r = props.radius * Math.sqrt(next());
      const a = 2 * Math.PI * next();
      quat.fromEuler(rotation, 360 * next(), 360 * next(), 360 * next());
      out.push({
        kind,
        seed: uniformInt(generator, 0, 0xffffff),
        position: [
          props.center[0] + r * Math.cos(a),
          props.center[1] + props.height * (0.5 + next()),
          props.center[2] + r * Math.sin(a),
        ],
        rotation: [rotation[0], rotation[1], rotation[2], rotation[3]],
      });
    }
  });
  return out;
}

/** Where a field's dormant props are let go from: a disc about `focus`, `height` above it. */
export interface PropDrop {
  kind: number;
  // World units
  focus: Vec3;
  radius: number;
  height: number;
  // What each prop's size is drawn from, times its kind's
  size: [number, number];
}

/**
 * Lets up to `count` of a field's dormant props of `drop.kind` fall: each at a random place over
 * the disc, a quarter of the height either way, a random turn and size, at rest. Returns how
 * many fell: fewer when the kind runs out of dormant props.
 */
export function dropProps(
  props: PropWorldSystem,
  entity: Entity,
  count: number,
  drop: PropDrop,
  generator: RandomGenerator,
): number {
  const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
  const next = () => uniformFloat64(generator);
  const owners = slotOwners(field, drop.kind);
  const rotation = quat.create();
  let live = field.liveCounts()[drop.kind];
  let dropped = 0;
  // A kind's live props hold its first slots, so the one dropped next is the next slot's
  while (dropped < count && live < owners.length) {
    const r = drop.radius * Math.sqrt(next());
    const a = 2 * Math.PI * next();
    quat.fromEuler(rotation, 360 * next(), 360 * next(), 360 * next());
    props.placeProp(
      field,
      owners[live],
      [
        drop.focus[0] + r * Math.cos(a),
        drop.focus[1] + drop.height * (0.75 + 0.5 * next()),
        drop.focus[2] + r * Math.sin(a),
      ],
      [rotation[0], rotation[1], rotation[2], rotation[3]],
      drop.size[0] + (drop.size[1] - drop.size[0]) * next(),
    );
    live++;
    dropped++;
  }
  showLive(entity);
  return dropped;
}

/**
 * Takes up to `count` of a field's live props, picked at random, out of the world. Each kind's
 * live props keep its first slots: the retired prop trades slots with the kind's last live one.
 * Returns how many were taken.
 */
export function retireProps(
  props: PropWorldSystem,
  entity: Entity,
  count: number,
  generator: RandomGenerator,
): number {
  const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
  const batches = entity.getComponent<InstanceRenderComponent>(
    InstanceRenderComponent.componentName,
  ).batches;
  const live: number[] = [];
  field.props.forEach((prop, i) => {
    if (!prop.dormant) live.push(i);
  });
  const owners = field.kinds.map((_, kind) => slotOwners(field, kind));
  const counts = field.liveCounts();
  let retired = 0;
  for (; retired < count && live.length > 0; retired++) {
    // A random live prop, swapped out of the list
    const pick = uniformInt(generator, 0, live.length - 1);
    const index = live[pick];
    live[pick] = live[live.length - 1];
    live.pop();
    const kind = field.props[index].kind;
    retireSlot(props, field, batches[kind], owners[kind], index, --counts[kind]);
  }
  showLive(entity);
  return retired;
}

/**
 * Takes the props `indices` of a field (live ones) out of the world, as retireProps does those
 * it picks.
 */
export function retirePropsAt(props: PropWorldSystem, entity: Entity, indices: number[]): void {
  const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
  const batches = entity.getComponent<InstanceRenderComponent>(
    InstanceRenderComponent.componentName,
  ).batches;
  const owners = field.kinds.map((_, kind) => slotOwners(field, kind));
  const counts = field.liveCounts();
  for (const index of indices) {
    if (field.props[index].dormant) continue;
    const kind = field.props[index].kind;
    retireSlot(props, field, batches[kind], owners[kind], index, --counts[kind]);
  }
  showLive(entity);
}

// Retires prop `index`, trading slots with its kind's last live one (the holder of slot `end`)
function retireSlot(
  props: PropWorldSystem,
  field: RigidPropsComponent,
  batch: InstanceRenderComponent['batches'][number],
  owners: number[],
  index: number,
  end: number,
): void {
  const last = owners[end];
  const from = field.slots[index];
  const to = field.slots[last];
  field.slots[index] = to;
  field.slots[last] = from;
  owners[from] = last;
  owners[to] = index;
  // The slots' params (a procedural prop's seed, its tint) go with their props
  const { records } = batch;
  if (records.kind === 'upload') {
    const a = from * MESH_INSTANCE_FLOATS + MESH_INSTANCE.params;
    const b = to * MESH_INSTANCE_FLOATS + MESH_INSTANCE.params;
    for (let k = 0; k < 4; k++) {
      const param = records.data[a + k];
      records.data[a + k] = records.data[b + k];
      records.data[b + k] = param;
    }
    // A prop comes back into the world untinted
    records.data[b + 2] = 0;
    records.data[b + 3] = 0;
  }
  props.reslot(field, last);
  props.retireProp(field, index);
}

// Which prop holds each slot of a kind's batch
export function slotOwners(field: RigidPropsComponent, kind: number): number[] {
  const owners: number[] = [];
  field.props.forEach((prop, i) => {
    if (prop.kind === kind) owners[field.slots[i]] = i;
  });
  return owners;
}

/** Draws each kind's live props of a field's entity: they hold its first slots. */
export function showLive(entity: Entity): void {
  const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
  const live = field.liveCounts();
  entity
    .getComponent<InstanceRenderComponent>(InstanceRenderComponent.componentName)
    .batches.forEach((batch, kind) => {
      if (batch.records.kind === 'upload') batch.records.count = live[kind];
    });
}
