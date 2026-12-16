import { beforeEach, describe, expect, it } from 'vitest';
import { ColliderComponent } from '../../../components/physics/ColliderComponent';
import { PhysicsZoneComponent } from '../../../components/physics/PhysicsZoneComponent';
import { RigidPropsComponent } from '../../../components/physics/RigidPropsComponent';
import { dealAction } from '../../../components/physics/WorldActionsComponent';
import { createShardField } from '../../../entities/shards';
import { type PropTestWorld, propTestWorld } from './propTestWorld';

const STRIKE = 7;

const LIFETIME = 12;

describe('shards as loose props', () => {
  let t: PropTestWorld;

  beforeEach(async () => {
    t = await propTestWorld();
    await t.run(1 / 60);
  });

  interface Shard {
    position: number[];
    velocity: number[];
    spin: number[];
    half: number[];
  }

  // Of 1000 kg/m³, 10 cm cubes at rest two metres up unless told otherwise
  const shards = (given: Partial<Shard>[], lifetime = LIFETIME) => {
    const all = given.map((shard) => ({
      position: [0, 2, 0],
      velocity: [0, 0, 0],
      spin: [0, 0, 0],
      half: [0.05, 0.05, 0.05],
      ...shard,
    }));
    const column = (of: (shard: Shard) => number[]) => Float32Array.from(all.flatMap(of));
    const table = {
      count: all.length,
      positions: column((shard) => shard.position),
      rotations: column(() => [0, 0, 0, 1]),
      halfExtents: column((shard) => shard.half),
      velocities: column((shard) => shard.velocity),
      spins: column((shard) => shard.spin),
      masses: column(({ half: [x, y, z] }) => [8000 * x * y * z]),
    };
    return createShardField(t.world, {
      label: 'shards',
      unit: 1,
      shards: { lifetime, spentStrike: STRIKE, table },
      tints: all.map(() => 0xffffff),
    }).getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
  };

  // Where a shard is and how fast it goes, as the simulation has it
  const shard = (field: RigidPropsComponent, index = 0) => {
    const { shards: batch } = t.field(field);
    const slot = batch!.index.subarray(0, batch!.total).indexOf(index);
    const of = (values: ArrayLike<number>) => [0, 1, 2].map((k) => values[3 * slot + k]);
    return { position: of(batch!.position), velocity: of(batch!.velocity), slot };
  };

  const simulated = () => {
    const zone = t.world.createEntity('object');
    zone.addComponent(
      new PhysicsZoneComponent({ level: 'simple', region: 'everywhere', priority: 1 }),
    );
    t.world.addEntity(zone);
  };

  it('enter the world at their own size, mass and velocity, without bodies', async () => {
    const field = shards([{ half: [0.1, 0.05, 0.02], velocity: [3, 0, 0], spin: [0, 2, 0] }]);
    await t.run(1 / 60);
    const { shards: batch, masses, live } = t.field(field);
    expect(live.size).toBe(0);
    expect([...batch!.half].map((value) => +value.toFixed(5))).toEqual([0.1, 0.05, 0.02]);
    expect(masses[0]).toBeCloseTo(8000 * 0.1 * 0.05 * 0.02, 4);
    expect(shard(field).velocity[0]).toBeCloseTo(3, 1);
    expect(batch!.spin[1]).toBeCloseTo(2, 1);
  });

  it('go through each other, land on the floor and lie still', async () => {
    const field = shards([{}, { position: [0.02, 2, 0] }]);
    await t.run(3);
    for (const index of [0, 1]) {
      const { position } = shard(field, index);
      expect(position[1]).toBeCloseTo(0.05, 2);
      expect(Math.abs(position[0])).toBeLessThan(0.6);
    }
    expect(t.field(field).shards!.awake).toBe(0);
  });

  it('a whole body of them, thrown apart, comes to rest on the floor and none under it', async () => {
    const field = shards(
      Array.from({ length: 400 }, (_, i) => ({
        position: [0.1 * (i % 5), 0.05 + 0.02 * i * 0.2, 0.1 * (i % 7)],
        velocity: [9 * Math.sin(i), 6 * Math.cos(3 * i), 9 * Math.cos(i)],
        spin: [Math.sin(5 * i) * 20, Math.cos(7 * i) * 20, 0],
        half: [0.02 + 0.01 * (i % 4), 0.03, 0.015 + 0.01 * (i % 3)],
      })),
    );
    await t.run(6);
    const { shards: batch } = t.field(field);
    expect(batch!.awake).toBeLessThan(8);
    for (let i = 0; i < 400; i++) {
      expect(shard(field, i).position[1]).toBeGreaterThan(0.01);
      expect(shard(field, i).position[1]).toBeLessThan(0.07);
    }
  });

  it('are stopped by a wall', async () => {
    const wall = t.world.createEntity('object');
    wall.addComponent(
      t.world.createComponent(ColliderComponent, {
        shape3D: { kind: 'box', center: [2, 1, 0], halfExtents: [0.1, 3, 3] },
      }),
    );
    t.world.addEntity(wall);
    await t.run(1 / 60);
    const field = shards([
      { velocity: [60, 0, 0] },
      { velocity: [8, 0, 1] },
      { position: [0, 0.05, 0], velocity: [5, 0, 0] },
    ]);
    await t.run(3);
    for (const index of [0, 1, 2]) expect(shard(field, index).position[0]).toBeLessThan(1.9);
  });

  it('shrink away over the end of their life, all gone by it', async () => {
    const field = shards(
      Array.from({ length: 50 }, () => ({})),
      2,
    );
    await t.run(1);
    expect(t.field(field).shards!.total).toBe(50);
    await t.run(0.6);
    const left = t.field(field).shards!.total;
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(50);
    await t.run(0.6);
    expect(t.field(field).shards!.total).toBe(0);
    for (let i = 0; i < 50; i++) expect(t.field(field).poses[8 * i + 7]).toBe(0);
  });

  it('are struck by a blade, but not by the strike they come from', async () => {
    const field = shards([{}]);
    simulated();
    await t.run(1 / 60);
    const sweep = async (strike: number) => {
      const y = shard(field).position[1];
      t.actions.sweeping = [strike];
      dealAction(t.actions, {
        kind: 'sweep',
        strike,
        mass: 5,
        tier: 'attack',
        before: [-0.2, y, -1, -0.2, y, 1],
        from: [0.2, y, -1],
        to: [0.2, y, 1],
        radius: 0.05,
        dt: 1 / 60,
      });
      await t.run(1 / 60);
      return shard(field).velocity[0];
    };
    expect(await sweep(STRIKE)).toBeCloseTo(0, 3);
    expect(await sweep(STRIKE + 1)).toBeGreaterThan(1);
  });

  it('lying still, fly again when a blade strikes them', async () => {
    const field = shards([{}]);
    simulated();
    await t.run(2);
    expect(t.field(field).shards!.awake).toBe(0);
    const [x, , z] = shard(field).position;
    t.actions.sweeping = [STRIKE + 2];
    dealAction(t.actions, {
      kind: 'sweep',
      strike: STRIKE + 2,
      mass: 5,
      tier: 'attack',
      before: [x - 0.2, 0.05, z - 1, x - 0.2, 0.05, z + 1],
      from: [x + 0.2, 0.05, z - 1],
      to: [x + 0.2, 0.05, z + 1],
      radius: 0.05,
      dt: 1 / 60,
    });
    await t.run(0.1);
    expect(shard(field).velocity[0]).toBeGreaterThan(0.5);
    // At 20 m/s friction takes three and a half seconds to stop what slides, and it ends up rolling
    await t.run(6);
    expect(t.field(field).shards!.awake).toBe(0);
  });
});
