import { GLTF_DEFAULT_MATERIAL } from '@renderer/assets/GltfModel';
import { MESH_INSTANCE, MESH_INSTANCE_FLOATS } from '@renderer/frame/types';
import { mersenne } from 'pure-rand/generator/mersenne';
import { beforeEach, describe, expect, it } from 'vitest';
import { RigidPropsComponent } from '../../../components/physics/RigidPropsComponent';
import { InstanceRenderComponent } from '../../../components/rendering/InstanceRenderComponent';
import type { Entity } from '../../../core/ecs/Entity';
import type { World } from '../../../core/ecs/World';
import { createRigidProps, dropProps, retireProps } from '../../../entities/rigidProps';
import type { PropWorldSystem } from '../props/main/PropWorldSystem';
import { type PropTestWorld, propTestWorld } from './propTestWorld';

const CAPACITY = 10;
const DROP = { kind: 0, focus: [0, 0, 0] as [number, number, number], radius: 2, height: 2 };

describe('dropping and retiring props', () => {
  let t: PropTestWorld;
  let world: World;
  let props: PropWorldSystem;
  let entity: Entity;
  let field: RigidPropsComponent;

  const records = () => {
    const r = entity.getComponent<InstanceRenderComponent>(InstanceRenderComponent.componentName)
      .batches[0].records;
    if (r.kind !== 'upload') throw new Error('uploaded records expected');
    return r;
  };
  const bodies = () => t.bodies(field);
  const live = () => field.props.flatMap((prop, i) => (prop.dormant ? [] : [i]));

  beforeEach(async () => {
    t = await propTestWorld();
    world = t.world;
    props = t.props;
    entity = createRigidProps(world, {
      label: 'cubes',
      unit: 1,
      kinds: [
        {
          id: 'cube',
          halfExtents: [0.1, 0.1, 0.1],
          mass: 1,
          air: 'body',
          material: GLTF_DEFAULT_MATERIAL,
        },
      ],
      props: Array.from({ length: CAPACITY }, (_, i) => ({
        kind: 0,
        position: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        seed: i,
        dormant: true,
      })),
    });
    field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
    // A glTF prop's slot carries no seed: mark each slot with its prop's to follow it about
    field.props.forEach((prop, i) => {
      records().data[field.slots[i] * MESH_INSTANCE_FLOATS + MESH_INSTANCE.params] = prop.seed!;
    });
  });

  it('drops dormant props into the air over the disc, and no more than there are', async () => {
    // The field was added this frame: it is sent with its first props placed
    const generator = mersenne(1);
    expect(dropProps(props, entity, 4, { ...DROP, size: [1, 1] }, generator)).toBe(4);
    expect(records().count).toBe(4);
    await t.run(1 / 60, 1e-4);
    for (const i of live()) {
      const { x, y, z } = bodies()[i]!.translation();
      expect(Math.hypot(x, z)).toBeLessThanOrEqual(2);
      expect(y).toBeGreaterThanOrEqual(1.5);
    }
    expect(dropProps(props, entity, 20, { ...DROP, size: [1, 1] }, generator)).toBe(6);
    expect(records().count).toBe(CAPACITY);
    for (let i = 0; i < 120; i++) await world.updateRender(1 / 60);
    // They fell to the floor
    for (const i of live()) expect(bodies()[i]!.translation().y).toBeLessThan(0.5);
  });

  it('draws each frame where the call sent the frame before left the props', async () => {
    dropProps(props, entity, 3, { ...DROP, size: [1, 1] }, mersenne(3));
    await t.run(1 / 60);
    for (let frame = 0; frame < 3; frame++) {
      const before = live().map((i) => bodies()[i]!.translation());
      await t.run(1 / 60);
      live().forEach((i, n) => {
        const at = field.slots[i] * MESH_INSTANCE_FLOATS;
        expect(records().data[at + MESH_INSTANCE.row0 + 3]).toBeCloseTo(before[n].x, 5);
        expect(records().data[at + MESH_INSTANCE.row1 + 3]).toBeCloseTo(before[n].y, 5);
        expect(records().data[at + MESH_INSTANCE.row2 + 3]).toBeCloseTo(before[n].z, 5);
      });
    }
  });

  it('makes a bigger prop heavier with its volume', async () => {
    dropProps(props, entity, 1, { ...DROP, size: [2, 2] }, mersenne(1));
    await t.run(1 / 60);
    expect(bodies()[live()[0]]!.collider(0).mass()).toBeCloseTo(8, 5);
  });

  it('weighs a prop as its kind is when it is placed, those out already as they were', async () => {
    const generator = mersenne(1);
    dropProps(props, entity, 1, { ...DROP, size: [1, 1] }, generator);
    await t.run(1 / 60);
    const [first] = live();
    field.kinds[0].mass = 5;
    dropProps(props, entity, 1, { ...DROP, size: [1, 1] }, generator);
    await t.run(1 / 60);
    const second = live().find((i) => i !== first)!;
    expect(bodies()[first]!.collider(0).mass()).toBeCloseTo(1, 5);
    expect(bodies()[second]!.collider(0).mass()).toBeCloseTo(5, 5);
  });

  it('retires random live props, the drawn ones keeping the first slots and their seeds', async () => {
    const generator = mersenne(2);
    dropProps(props, entity, 7, { ...DROP, size: [1, 1] }, generator);
    expect(retireProps(props, entity, 3, generator)).toBe(3);
    expect(records().count).toBe(4);
    const drawn = live();
    expect(drawn).toHaveLength(4);
    // Every live prop draws into one of the first slots, with its own seed there
    expect(drawn.map((i) => field.slots[i]).sort()).toEqual([0, 1, 2, 3]);
    for (const i of drawn) {
      expect(records().data[field.slots[i] * MESH_INSTANCE_FLOATS + MESH_INSTANCE.params]).toBe(
        field.props[i].seed,
      );
    }
    await t.run(1 / 60);
    for (const i of field.props.keys()) {
      if (!drawn.includes(i)) expect(bodies()[i]).toBeUndefined();
    }
    // What is dropped next takes the next free slot
    dropProps(props, entity, 1, { ...DROP, size: [1, 1] }, generator);
    expect(
      live()
        .map((i) => field.slots[i])
        .sort(),
    ).toEqual([0, 1, 2, 3, 4]);
    expect(retireProps(props, entity, 100, generator)).toBe(5);
    expect(records().count).toBe(0);
  });
});
