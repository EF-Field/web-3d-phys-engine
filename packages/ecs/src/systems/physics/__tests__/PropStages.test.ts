import { GLTF_DEFAULT_MATERIAL } from '@renderer/assets/GltfModel';
import { vec3 } from 'gl-matrix';
import { beforeEach, describe, expect, it } from 'vitest';
import { CastEffectsComponent } from '../../../components/combat/CastEffectsComponent';
import {
  type RigidPropKind,
  RigidPropsComponent,
} from '../../../components/physics/RigidPropsComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import type { KickLob } from '../../../components/physics/WorldActionsComponent';
import { InstanceRenderComponent } from '../../../components/rendering/InstanceRenderComponent';
import type { World } from '../../../core/ecs/World';
import { createForceFieldEntity } from '../../../entities/areaEffects/forceField';
import { createRigidProps } from '../../../entities/rigidProps';
import { LifecycleSystem } from '../../core/LifecycleSystem';
import { PropState } from '../props/protocol';
import { moduleView } from './moduleView';
import { type PropTestWorld, propTestWorld } from './propTestWorld';

const UNIT = 4;
const LEAF: RigidPropKind = {
  id: 'leaf',
  halfExtents: [0.04, 0.001, 0.025],
  mass: 0.001,
  air: 'plate',
  material: GLTF_DEFAULT_MATERIAL,
};

describe('the modules of a prop field', () => {
  let t: PropTestWorld;
  let world: World;

  const run = (seconds: number) => t.run(seconds);
  const viewOf = (field: RigidPropsComponent) => moduleView(t.field(field).modules!);

  beforeEach(async () => {
    t = await propTestWorld();
    world = t.world;
  });

  // Leaves on a grid 0.5 world units apart, `height` up, in a field that heaps them
  const leaves = (count: number, height: number) => {
    const entity = createRigidProps(world, {
      label: 'leaves',
      unit: UNIT,
      kinds: [LEAF],
      props: Array.from({ length: count }, (_, i) => ({
        kind: 0,
        position: [(i % 4) * 0.5, height, Math.floor(i / 4) * 0.5] as [number, number, number],
        rotation: [0, 0, 0, 1] as [number, number, number, number],
      })),
    });
    const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
    field.modules = {
      heap: { cellSize: 2 * LEAF.halfExtents[0] * UNIT, bulk: 3 },
      clusters: true,
      crowd: true,
    };
    return { entity, field };
  };

  it('lays the leaves that come to rest in the heaps, their bodies out of the world', async () => {
    const { entity, field } = leaves(8, 0.5);
    await run(4);
    const bodies = t.bodies(field);
    for (let i = 0; i < 8; i++) {
      expect(viewOf(field).holds(i)).toBe(true);
      expect(bodies[i]).toBeUndefined();
    }
    // The record shows the heap's pose, not the body's
    const { records } = entity.getComponent<InstanceRenderComponent>(
      InstanceRenderComponent.componentName,
    ).batches[0];
    const slot = field.slots[3];
    expect(records.kind === 'upload' && records.data[slot * 16 + 7]).toBeCloseTo(
      viewOf(field).pose[3 * 7 + 1],
      5,
    );
  });

  it('heaps only what rests on the ground: a leaf lying on a loose box stays a body', async () => {
    const crate: RigidPropKind = {
      id: 'crate',
      halfExtents: [0.4, 0.15, 0.4],
      mass: 20,
      air: 'body',
      material: GLTF_DEFAULT_MATERIAL,
    };
    createRigidProps(world, {
      label: 'crate',
      unit: UNIT,
      kinds: [crate],
      props: [{ kind: 0, position: [0.75, 0.15 * UNIT, 0.25], rotation: [0, 0, 0, 1] }],
    });
    // Two rows over the crate (x 0..1.5, z 0 and 0.5), two beside it on the floor
    const { field } = leaves(8, 2);
    field.props[6].position = [6, 2, 0];
    field.props[7].position = [6.5, 2, 0];
    await run(5);
    const bodies = t.bodies(field);
    for (let i = 0; i < 6; i++) {
      expect(bodies[i]!.translation().y).toBeGreaterThan(0.2 * UNIT);
      expect(viewOf(field).holds(i)).toBe(false);
    }
    expect(viewOf(field).holds(6)).toBe(true);
    expect(viewOf(field).holds(7)).toBe(true);
  });

  it('gathers the leaves a core in the air lifts into a ball about it, which falls into heaps when the field ends', async () => {
    t = await propTestWorld([new LifecycleSystem()], UNIT);
    world = t.world;
    const live = async (seconds: number) => {
      for (let s = 0; s < seconds; s += 1 / 60) {
        await world.updateLogic(1 / 60);
        await world.updateRender(1 / 60);
      }
    };
    // More than a lift brings back as bodies: the rest fly without
    const count = 48;
    const { field } = leaves(count, 0.5);
    await run(4);
    for (let i = 0; i < count; i++) expect(viewOf(field).holds(i)).toBe(true);
    // A core 2 m over the leaves, pulling 4 g, gravity on as ever
    const core: [number, number, number] = [0.75, 2 * UNIT, 2.75];
    createForceFieldEntity(world, {
      at: core,
      region: { kind: 'cylinder', base: [0, -2 * UNIT, 0], radius: UNIT, height: 4 * UNIT },
      law: { kind: 'radial', strength: -4 * 9.81, core: 0.25 },
      damping: 2,
      seconds: 3,
    });
    // Where each leaf is, world units: in its module's pose, or its body's
    const at = (i: number) => {
      if (viewOf(field).holds(i)) return viewOf(field).pose.subarray(i * 7, i * 7 + 3);
      const p = t.bodies(field)[i]!.translation();
      return [p.x, p.y, p.z];
    };
    const fromCore = (i: number) => {
      const p = at(i);
      return Math.hypot(p[0] - core[0], p[1] - core[1], p[2] - core[2]);
    };
    await live(2);
    // Up at the core, gathered into its ball
    expect(viewOf(field).clusters.list).toHaveLength(1);
    expect(viewOf(field).clusters.size).toBeGreaterThan(0.9 * count);
    for (let i = 0; i < count; i++) expect(fromCore(i)).toBeLessThan(0.25 * UNIT);
    // The field gone, they fall and lie in heaps again
    await live(4);
    expect(viewOf(field).clusters.list).toHaveLength(0);
    for (let i = 0; i < count; i++) {
      expect(viewOf(field).holds(i)).toBe(true);
      expect(viewOf(field).inCluster(i) || viewOf(field).flies(i)).toBe(false);
      expect(at(i)[1]).toBeLessThan(0.1 * UNIT);
    }
  });

  it('lifts a whole heap in a field pulling up harder than gravity, its bottom as its top', async () => {
    for (const up of [5, 15]) {
      // A metre the field's unit, as in a scene
      t = await propTestWorld([], UNIT);
      world = t.world;
      // One heap: the leaves fall into the same column
      const entity = createRigidProps(world, {
        label: 'leaves',
        unit: UNIT,
        kinds: [LEAF],
        props: Array.from({ length: 8 }, (_, i) => ({
          kind: 0,
          position: [0, 0.2 + 0.1 * i, 0] as [number, number, number],
          rotation: [0, 0, 0, 1] as [number, number, number, number],
        })),
      });
      const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
      field.modules = {
        heap: { cellSize: 2 * LEAF.halfExtents[0] * UNIT, bulk: 3 },
        clusters: true,
        crowd: true,
      };
      await run(4);
      for (let i = 0; i < 8; i++) expect(viewOf(field).holds(i)).toBe(true);
      createForceFieldEntity(world, {
        at: [0, 0, 0],
        region: { kind: 'cylinder', base: [0, 0, 0], radius: UNIT, height: 2 * UNIT },
        law: { kind: 'uniform', acceleration: [0, up, 0] },
        damping: 0,
        seconds: 1,
      });
      await run(0.3);
      // In the heap: held by a module and not flying out of it
      const piled = Array.from(
        { length: 8 },
        (_, i) => viewOf(field).holds(i) && !viewOf(field).flies(i),
      );
      // Short of gravity the heap stays; past it, every leaf of it goes up
      expect(piled.every((held) => held === up < 9.81)).toBe(true);
    }
  });

  it.each([
    ['', false],
    [' under an attractor whose pull reaches it', true],
  ])(
    'knocks a heap up%s, each leaf its own way, floats them weightless, and lets them fall',
    async (_, attracted) => {
      t = await propTestWorld([new LifecycleSystem()], UNIT);
      world = t.world;
      // The field's age and end are kept on the logic tick
      const live = async (seconds: number) => {
        for (let s = 0; s < seconds; s += 1 / 60) {
          await world.updateLogic(1 / 60);
          await world.updateRender(1 / 60);
        }
      };
      const entity = createRigidProps(world, {
        label: 'leaves',
        unit: UNIT,
        kinds: [LEAF],
        props: Array.from({ length: 16 }, (_, i) => ({
          kind: 0,
          position: [(i % 4) * 0.05, 0.2 + 0.1 * i, 0] as [number, number, number],
          rotation: [0, 0, 0, 1] as [number, number, number, number],
        })),
      });
      const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
      field.modules = {
        heap: { cellSize: 2 * LEAF.halfExtents[0] * UNIT, bulk: 3 },
        clusters: true,
        crowd: true,
      };
      await run(4);
      // Where each leaf is, metres: on its heap or in the air as a body of its own
      const heights = () =>
        t
          .bodies(field)
          .map((body, i) =>
            viewOf(field).holds(i)
              ? viewOf(field).pose[i * 7 + 1] / UNIT
              : body!.translation().y / UNIT,
          );
      // Thrown up for 2 m against gravity alone, then weightless for 3 s from when it would stop
      const up = Math.sqrt(2 * 9.81 * 2);
      const rise = up / 9.81;
      // An attractor away to the side, whose pull at the heap is a few percent of gravity
      if (attracted) {
        createForceFieldEntity(world, {
          at: [6 * UNIT, 2 * UNIT, 0],
          region: {
            kind: 'cylinder',
            base: [0, -4 * UNIT, 0],
            radius: 8 * UNIT,
            height: 8 * UNIT,
          },
          law: { kind: 'radial', strength: -90, core: 0.5, falloff: 'inverseSquare' },
          damping: 0,
        });
      }
      t.actions.dealt.push({
        kind: 'kick',
        shape: { kind: 'cylinder', base: [0, 0, 0], radius: UNIT, height: UNIT },
        velocity: [0, up, 0],
        spread: 0.3,
        ballistic: true,
        serial: ++t.actions.serial,
      });
      createForceFieldEntity(world, {
        at: [0, 0, 0],
        region: { kind: 'cylinder', base: [0, 0, 0], radius: 4 * UNIT, height: 5 * UNIT },
        law: { kind: 'uniform', acceleration: [0, 9.81, 0] },
        damping: 0,
        delay: rise,
        seconds: rise + 3,
      });
      await live(rise);
      const risen = heights();
      const mean = risen.reduce((a, b) => a + b, 0) / risen.length;
      // Up near 2 m, not all to one height
      expect(mean).toBeGreaterThan(1.3);
      expect(Math.max(...risen) - Math.min(...risen)).toBeGreaterThan(0.3);
      await live(2);
      // Still up, weightless
      for (const y of heights()) expect(y).toBeGreaterThan(0.5);
      // Gravity back, they fall; but what the attractor draws to it, it keeps
      if (attracted) return;
      await live(4);
      for (const y of heights()) expect(y).toBeLessThan(0.5);
    },
  );

  it('lets the ball an attractor without a lifetime holds fall into heaps once it is taken away', async () => {
    t = await propTestWorld([new LifecycleSystem()], UNIT);
    world = t.world;
    const live = async (seconds: number) => {
      for (let s = 0; s < seconds; s += 1 / 60) {
        await world.updateLogic(1 / 60);
        await world.updateRender(1 / 60);
      }
    };
    const count = 48;
    const { field } = leaves(count, 0.5);
    await run(4);
    const attractor = createForceFieldEntity(world, {
      at: [0.75, 2 * UNIT, 2.75],
      region: { kind: 'cylinder', base: [0, -2 * UNIT, 0], radius: UNIT, height: 4 * UNIT },
      law: { kind: 'radial', strength: -4 * 9.81, core: 0.25 },
      damping: 2,
    });
    await live(4);
    expect(viewOf(field).clusters.list).toHaveLength(1);
    world.removeEntity(attractor);
    await live(4);
    expect(viewOf(field).clusters.list).toHaveLength(0);
    for (let i = 0; i < count; i++) expect(viewOf(field).inCluster(i)).toBe(false);
  });

  // A cloud of leaves off to one side of an attractor that nothing damps, 2 m up
  const drawnIn = async (rate: 30 | 60) => {
    t = await propTestWorld([], UNIT);
    world = t.world;
    t.props.rate = rate;
    const count = 600;
    const entity = createRigidProps(world, {
      label: 'leaves',
      unit: UNIT,
      kinds: [LEAF],
      props: Array.from({ length: count }, (_, i) => ({
        kind: 0,
        position: [
          ((i % 10) - 5) * 0.3 + 3,
          Math.floor(i / 100) * 0.3 + 6,
          ((Math.floor(i / 10) % 10) - 5) * 0.3,
        ] as [number, number, number],
        rotation: [0, 0, 0, 1] as [number, number, number, number],
      })),
    });
    const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
    field.modules = {
      heap: { cellSize: 2 * LEAF.halfExtents[0] * UNIT, bulk: 3 },
      clusters: true,
      crowd: true,
    };
    const at: [number, number, number] = [0, 2 * UNIT, 0];
    createForceFieldEntity(world, {
      at,
      region: { kind: 'sphere', center: [0, 0, 0], radius: 12 * UNIT },
      law: { kind: 'radial', strength: -360, core: 0.5, falloff: 'inverseSquare' },
      damping: 0,
    });
    return { field, at, count };
  };

  it.each([30, 60] as const)(
    'keeps what an attractor has drawn to its well there, at %i ticks a second',
    async (rate) => {
      const { field, at, count } = await drawnIn(rate);
      await t.run(3, 1 / rate);
      for (let s = 0; s < 4; s += 1 / rate) {
        await t.run(1 / rate, 1 / rate);
        const clusters = viewOf(field).clusters.list.filter(
          (cluster) => cluster.members.length > 0,
        );
        expect(clusters).toHaveLength(1);
        expect(vec3.distance(clusters[0].position, at)).toBeLessThan(0.05 * UNIT);
      }
      expect(viewOf(field).clusters.list[0].members).toHaveLength(count);
    },
  );

  it.each([30, 60] as const)(
    'stops a ball that falls through an attractor’s well there, at %i ticks a second',
    async (rate) => {
      t = await propTestWorld([new LifecycleSystem()], UNIT);
      world = t.world;
      t.props.rate = rate;
      const count = 100;
      const at: [number, number, number] = [0, 2 * UNIT, 0];
      const entity = createRigidProps(world, {
        label: 'leaves',
        unit: UNIT,
        kinds: [LEAF],
        props: Array.from({ length: count }, (_, i) => ({
          kind: 0,
          position: [((i % 10) - 5) * 0.1, at[1] + 0.5, (Math.floor(i / 10) - 5) * 0.1] as [
            number,
            number,
            number,
          ],
          rotation: [0, 0, 0, 1] as [number, number, number, number],
        })),
      });
      const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
      field.modules = {
        heap: { cellSize: 2 * LEAF.halfExtents[0] * UNIT, bulk: 3 },
        clusters: true,
        crowd: true,
      };
      createForceFieldEntity(world, {
        at,
        region: { kind: 'sphere', center: [0, 0, 0], radius: 12 * UNIT },
        law: { kind: 'radial', strength: -360, core: 0.5, falloff: 'inverseSquare' },
        damping: 0,
      });
      const step = async () => {
        await world.updateLogic(1 / rate);
        await world.updateRender(1 / rate);
      };
      const balls = () =>
        viewOf(field).clusters.list.filter((cluster) => cluster.members.length > 0);
      for (let s = 0; s < 3; s += 1 / rate) await step();
      expect(balls()).toHaveLength(1);
      // A stronger one over the well draws the ball up out of it, and lets it go
      const above: [number, number, number] = [at[0], at[1] + 1, at[2]];
      createForceFieldEntity(world, {
        at: above,
        region: { kind: 'sphere', center: [0, 0, 0], radius: 12 * UNIT },
        law: { kind: 'radial', strength: -3000, core: 0.5, falloff: 'inverseSquare' },
        damping: 2,
        seconds: 1.5,
      });
      for (let s = 0; s < 1.4; s += 1 / rate) await step();
      expect(balls()).toHaveLength(1);
      expect(balls()[0].position[1] - at[1]).toBeGreaterThan(0.8);
      let lowest = Infinity;
      for (let s = 0; s < 3; s += 1 / rate) {
        await step();
        for (const ball of balls()) lowest = Math.min(lowest, ball.position[1]);
      }
      // It fell on the well and went no further
      expect(lowest).toBeGreaterThan(at[1] - 0.05 * UNIT);
      expect(balls()).toHaveLength(1);
      expect(balls()[0].members).toHaveLength(count);
      expect(vec3.distance(balls()[0].position, at)).toBeLessThan(0.05 * UNIT);
    },
  );

  it('gathers one ball where two overlapping attractors carry the leaves, between their sources', async () => {
    const count = 400;
    const side = Math.sqrt(count);
    const entity = createRigidProps(world, {
      label: 'leaves',
      unit: UNIT,
      kinds: [LEAF],
      props: Array.from({ length: count }, (_, i) => ({
        kind: 0,
        position: [((i % side) - side / 2) * 0.3, 0.2, (Math.floor(i / side) - side / 2) * 0.3] as [
          number,
          number,
          number,
        ],
        rotation: [0, 0, 0, 1] as [number, number, number, number],
      })),
    });
    const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
    field.modules = {
      heap: { cellSize: 2 * LEAF.halfExtents[0] * UNIT, bulk: 3 },
      clusters: true,
      crowd: true,
    };
    await run(3);
    for (const x of [-UNIT / 2, UNIT / 2]) {
      createForceFieldEntity(world, {
        at: [x, 2 * UNIT, 0],
        region: { kind: 'cylinder', base: [0, -2 * UNIT, 0], radius: 3 * UNIT, height: 5 * UNIT },
        law: { kind: 'radial', strength: -40, core: 0.25 },
        damping: 2,
      });
    }
    await run(5);
    const view = viewOf(field);
    expect(view.clusters.list).toHaveLength(1);
    expect(view.clusters.list[0].members.length).toBeGreaterThan(count / 4);
    expect(Math.abs(view.clusters.list[0].position[0])).toBeLessThan(UNIT / 2);
  });

  it('brings every leaf several overlapping attractors lift into the ball at their well, loose boxes among them, and lets the boxes sleep there', async () => {
    const count = 900;
    const side = Math.sqrt(count);
    const entity = createRigidProps(world, {
      label: 'leaves',
      unit: UNIT,
      kinds: [LEAF],
      props: Array.from({ length: count }, (_, i) => ({
        kind: 0,
        position: [((i % side) - side / 2) * 0.3, 0.2, (Math.floor(i / side) - side / 2) * 0.3] as [
          number,
          number,
          number,
        ],
        rotation: [0, 0, 0, 1] as [number, number, number, number],
      })),
    });
    const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
    field.modules = {
      heap: { cellSize: 2 * LEAF.halfExtents[0] * UNIT, bulk: 3 },
      clusters: true,
      crowd: true,
    };
    const crate: RigidPropKind = {
      id: 'crate',
      halfExtents: [0.1, 0.1, 0.1],
      mass: 4,
      air: 'body',
      material: GLTF_DEFAULT_MATERIAL,
    };
    const crates = createRigidProps(world, {
      label: 'crates',
      unit: UNIT,
      kinds: [crate],
      props: Array.from({ length: 64 }, (_, i) => ({
        kind: 0,
        position: [((i % 8) - 3.5) * 1.2, 0.6, (Math.floor(i / 8) - 3.5) * 1.2] as [
          number,
          number,
          number,
        ],
        rotation: [0, 0, 0, 1] as [number, number, number, number],
      })),
    }).getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
    await run(3);
    for (const x of [-2 * UNIT, 0, 2 * UNIT]) {
      createForceFieldEntity(world, {
        at: [x, 2 * UNIT, 0],
        region: { kind: 'cylinder', base: [0, -2 * UNIT, 0], radius: 3 * UNIT, height: 5 * UNIT },
        law: { kind: 'radial', strength: -40, core: 0.25 },
        damping: 2,
      });
    }
    await run(8);
    const view = viewOf(field);
    expect(view.flight.size).toBe(0);
    expect(view.clusters.size + t.field(field).live.size).toBe(count);
    for (const body of t.present(crates)) expect(body.isSleeping()).toBe(true);
  });

  it('cuts through the ball a core in the air holds: a blade bats out the leaves it passes through', async () => {
    t = await propTestWorld([new LifecycleSystem()], UNIT);
    world = t.world;
    const live = async (seconds: number) => {
      for (let s = 0; s < seconds; s += 1 / 60) {
        await world.updateLogic(1 / 60);
        await world.updateRender(1 / 60);
      }
    };
    const count = 48;
    const { field } = leaves(count, 0.5);
    await run(4);
    const core: [number, number, number] = [0.75, 2 * UNIT, 2.75];
    createForceFieldEntity(world, {
      at: core,
      region: { kind: 'cylinder', base: [0, -2 * UNIT, 0], radius: UNIT, height: 4 * UNIT },
      law: { kind: 'radial', strength: -4 * 9.81, core: 0.25 },
      damping: 2,
      seconds: 3,
    });
    await live(2);
    const view = viewOf(field);
    const at = (i: number) => {
      if (view.holds(i)) return view.pose.subarray(i * 7, i * 7 + 3);
      const p = t.bodies(field)[i]!.translation();
      return [p.x, p.y, p.z];
    };
    const outside = () =>
      Array.from({ length: count }, (_, i) => at(i)).filter(
        (p) => Math.hypot(p[0] - core[0], p[1] - core[1], p[2] - core[2]) > 0.5 * UNIT,
      ).length;
    expect(outside()).toBe(0);
    // A blade standing through the core, across it along x at 30 m/s in a frame
    const dt = 1 / 60;
    t.actions.dealt.push({
      kind: 'sweep',
      strike: 1,
      mass: 2,
      tier: 'attack',
      before: [core[0] - 1, core[1] - 2, core[2], core[0] - 1, core[1] + 2, core[2]],
      from: [core[0] + 1, core[1] - 2, core[2]],
      to: [core[0] + 1, core[1] + 2, core[2]],
      radius: 0.5,
      dt,
      serial: ++t.actions.serial,
    });
    await live(0.1);
    // What it passed through flies out of the ball, the pull not yet having brought it back
    expect(outside()).toBeGreaterThan(count / 4);
  });

  it('leaves the gap a thin blade cuts through a held ball open until the pull has turned what it struck', async () => {
    t = await propTestWorld([new LifecycleSystem()], UNIT);
    world = t.world;
    const live = async (seconds: number) => {
      for (let s = 0; s < seconds; s += 1 / 60) {
        await world.updateLogic(1 / 60);
        await world.updateRender(1 / 60);
      }
    };
    const count = 48;
    const { field } = leaves(count, 0.5);
    await run(4);
    const core: [number, number, number] = [0.75, 2 * UNIT, 2.75];
    createForceFieldEntity(world, {
      at: core,
      // Wide enough to hold what the blade throws: a leaf it strikes flies some 4 m
      region: { kind: 'cylinder', base: [0, -2 * UNIT, 0], radius: 6 * UNIT, height: 4 * UNIT },
      law: { kind: 'radial', strength: -40, core: 0.25 },
      damping: 2,
    });
    const view = viewOf(field);
    const clustered = () =>
      Array.from({ length: count }, (_, i) => i).filter((i) => view.inCluster(i)).length;
    await live(3);
    expect(clustered()).toBe(count);
    // A blade 2 cm thick through the core, across it along x at 120 world units a second (30 m/s)
    const dt = 1 / 60;
    t.actions.dealt.push({
      kind: 'sweep',
      strike: 1,
      mass: 2,
      tier: 'attack',
      before: [core[0] - 1, core[1] - 2, core[2], core[0] - 1, core[1] + 2, core[2]],
      from: [core[0] + 1, core[1] - 2, core[2]],
      to: [core[0] + 1, core[1] + 2, core[2]],
      radius: 0.02,
      dt,
      serial: ++t.actions.serial,
    });
    await live(dt);
    const struck = count - clustered();
    expect(struck).toBeGreaterThan(0);
    // Flying out faster than the pull turns them within a leaf of the ball, they are not caught
    // back at once: only one struck at the blade's edge, barely moving, may be
    await live(0.1);
    expect(count - clustered()).toBeGreaterThanOrEqual(struck - 1);
    // Once the pull has brought them back to rest, the ball takes them in again
    await live(4);
    expect(clustered()).toBe(count);
  });

  it('fills its ball evenly, every way and from the middle out, however it was gathered and cut', async () => {
    t = await propTestWorld([new LifecycleSystem()], UNIT);
    world = t.world;
    const live = async (seconds: number) => {
      for (let s = 0; s < seconds; s += 1 / 60) {
        await world.updateLogic(1 / 60);
        await world.updateRender(1 / 60);
      }
    };
    // Leaves lying on one side of the core, so they all come in from there
    const count = 600;
    const side = Math.ceil(Math.sqrt(count));
    const entity = createRigidProps(world, {
      label: 'leaves',
      unit: UNIT,
      kinds: [LEAF],
      props: Array.from({ length: count }, (_, i) => ({
        kind: 0,
        position: [UNIT + (i % side) * 0.12, 0.2, Math.floor(i / side) * 0.12] as [
          number,
          number,
          number,
        ],
        rotation: [0, 0, 0, 1] as [number, number, number, number],
      })),
    });
    const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
    field.modules = {
      heap: { cellSize: 2 * LEAF.halfExtents[0] * UNIT, bulk: 3 },
      clusters: true,
      crowd: true,
    };
    await run(3);
    const core: [number, number, number] = [0, 2 * UNIT, 0];
    createForceFieldEntity(world, {
      at: core,
      region: { kind: 'cylinder', base: [0, -2 * UNIT, 0], radius: 4 * UNIT, height: 5 * UNIT },
      law: { kind: 'radial', strength: -40, core: 0.25 },
      damping: 2,
    });
    const view = viewOf(field);
    // Of the members: the share within half the radius (an even ball's is an eighth), and how
    // many of the outer ones lie toward each of the six ways along the axes
    const layout = () => {
      const [cluster] = view.clusters.list;
      const c = cluster.position;
      const r = cluster.radius;
      let inner = 0;
      const ways = [0, 0, 0, 0, 0, 0];
      for (const i of cluster.members) {
        const p = view.pose.subarray(i * 7, i * 7 + 3);
        const d = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
        const out = Math.hypot(d[0], d[1], d[2]);
        if (out < r / 2) inner++;
        if (out < 0.6 * r) continue;
        const axis = [0, 1, 2].reduce((a, b) => (Math.abs(d[b]) > Math.abs(d[a]) ? b : a));
        ways[2 * axis + (d[axis] > 0 ? 1 : 0)]++;
      }
      return { inner: inner / cluster.members.length, ways };
    };
    const even = () => {
      const { inner, ways } = layout();
      expect(inner).toBeCloseTo(1 / 8, 1);
      const mean = ways.reduce((a, b) => a + b) / ways.length;
      for (const n of ways) expect(Math.abs(n - mean)).toBeLessThan(mean / 3);
    };
    await live(4);
    expect(view.clusters.list).toHaveLength(1);
    even();
    for (let k = 0; k < 3; k++) {
      const c = view.clusters.list[0].position;
      t.actions.dealt.push({
        kind: 'sweep',
        strike: k + 1,
        mass: 2,
        tier: 'attack',
        before: [c[0] - 1, c[1] - 2, c[2] + 0.2 * k, c[0] - 1, c[1] + 2, c[2] + 0.2 * k],
        from: [c[0] + 1, c[1] - 2, c[2] + 0.2 * k],
        to: [c[0] + 1, c[1] + 2, c[2] + 0.2 * k],
        radius: 0.02,
        dt: 1 / 60,
        serial: ++t.actions.serial,
      });
      // What the blade threw flies clear of the fields' pull before it comes back and is seated
      await live(4);
      even();
    }
  });

  it('throws a heap and what flies over it to one place, each on its own arc', async () => {
    t = await propTestWorld([], UNIT);
    world = t.world;
    const { field } = leaves(16, 0.2);
    await run(4);
    const kick = (height: number, velocity: [number, number, number] | KickLob) =>
      t.actions.dealt.push({
        kind: 'kick',
        shape: { kind: 'cylinder', base: [0, 0, 0], radius: UNIT, height },
        velocity,
        spread: 0,
        ballistic: true,
        serial: ++t.actions.serial,
      });
    // Up over the ground first, so that the throw meets them all in the air
    const up = Math.sqrt(2 * 9.81 * 2);
    kick(UNIT, [0, up, 0]);
    await run(up / 9.81);
    const view = viewOf(field);
    expect(view.flight.size).toBe(16);
    const to: [number, number, number] = [6 * UNIT, 0, 0];
    kick(4 * UNIT, { to, rise: 1 });
    await run(0.2);
    // All on their way there, none left over where they were
    expect(view.flight.size).toBe(16);
    for (let i = 0; i < 16; i++) expect(view.pose[i * 7]).toBeGreaterThan(UNIT / 2);
    await run(3);
    for (let i = 0; i < 16; i++) {
      const [x, , z] = view.pose.subarray(i * 7, i * 7 + 3);
      expect(Math.hypot(x - to[0], z - to[2])).toBeLessThan(UNIT);
    }
  });

  it('bats away the leaves flying out of a heap that a blade sweeps through', async () => {
    t = await propTestWorld([], UNIT);
    world = t.world;
    const { field } = leaves(16, 0.2);
    await run(4);
    const up = Math.sqrt(2 * 9.81 * 2);
    t.actions.dealt.push({
      kind: 'kick',
      shape: { kind: 'cylinder', base: [0, 0, 0], radius: UNIT, height: UNIT },
      velocity: [0, up, 0],
      spread: 0,
      ballistic: true,
      serial: ++t.actions.serial,
    });
    await run(up / 9.81);
    const view = viewOf(field);
    expect(view.flight.size).toBe(16);
    // Where each leaf is along z, world units
    const along = () => Array.from({ length: 16 }, (_, i) => view.pose[i * 7 + 2]);
    const before = along();
    // A blade standing over the leaves' path, through them across z at 30 m/s in a frame
    const dt = 1 / 60;
    const x = 0.75;
    t.actions.dealt.push({
      kind: 'sweep',
      strike: 1,
      mass: 2,
      tier: 'attack',
      before: [x, 0, before[0] - 1, x, 16, before[0] - 1],
      from: [x, 0, before[0] + 1],
      to: [x, 16, before[0] + 1],
      radius: 1,
      dt,
      serial: ++t.actions.serial,
    });
    await run(0.1);
    // Each struck at the blade's 120 world units a second, slowed by the air after
    along().forEach((z, i) => expect(z - before[i]).toBeGreaterThan(2));
  });

  it('sweeps the arc a blade turned through in a frame, not the chord across it', async () => {
    t = await propTestWorld([], UNIT);
    world = t.world;
    // One leaf where the tip of a blade 4 world units long passes half way through a quarter turn,
    // well off the chord between where the tip was and is
    const reach = 4;
    const half = reach / Math.SQRT2;
    const entity = createRigidProps(world, {
      label: 'leaves',
      unit: UNIT,
      kinds: [LEAF],
      props: [{ kind: 0, position: [half, 0.2, half], rotation: [0, 0, 0, 1] }],
    });
    const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
    field.modules = {
      heap: { cellSize: 2 * LEAF.halfExtents[0] * UNIT, bulk: 3 },
      clusters: true,
      crowd: true,
    };
    await run(4);
    const view = viewOf(field);
    expect(view.holds(0) && !view.flies(0)).toBe(true);
    const low = view.pose[1];
    t.actions.dealt.push({
      kind: 'sweep',
      strike: 1,
      mass: 2,
      tier: 'attack',
      before: [0, low, 0, reach, low, 0],
      from: [0, low, 0],
      to: [0, low, reach],
      radius: 0.3,
      dt: 1 / 60,
      serial: ++t.actions.serial,
    });
    await run(1 / 60);
    // Off its heap: flying, or a body of its own
    expect(view.holds(0) && !view.flies(0)).toBe(false);
  });

  it('holds what flies within a field, and lets go what a blow carried wherever it flies', async () => {
    t = await propTestWorld([], UNIT);
    world = t.world;
    const { field } = leaves(3, 0.5);
    await run(4);
    const view = viewOf(field);
    const high = 10 * UNIT;
    const far = 10 * UNIT;
    // One in the field's reach, one far from it, and one as far that a blow has just thrown
    const loft = (index: number, x: number, speed: number) =>
      view.loft(index, [x, high, 0], [0, 0, speed]);
    loft(0, 0, 0);
    loft(1, far, 0);
    loft(2, -far, 20 * UNIT);
    t.field(field).strike(2);
    createForceFieldEntity(world, {
      at: [0, high, 0],
      region: { kind: 'sphere', center: [0, 0, 0], radius: 2 * UNIT },
      law: { kind: 'uniform', acceleration: [4 * 9.81, 0, 0] },
      damping: 0,
      seconds: 10,
    });
    await run(0.2);
    expect(view.pose[0]).toBeGreaterThan(0.1 * UNIT);
    expect(Math.abs(view.pose[7] - far)).toBeLessThan(0.1 * UNIT);
    await run(0.6);
    expect(view.flies(2)).toBe(true);
    expect(t.field(field).struck[2]).toBe(0);
    expect(t.field(field).thrown.size).toBe(0);
  });

  it('tells the states that changed, and each as looking at every prop would', async () => {
    t = await propTestWorld([], UNIT);
    world = t.world;
    const { field } = leaves(16, 0.5);
    await run(1 / 60);
    const registered = field.field!;
    const seen = Uint8Array.from(registered.output.states);
    const step = async () => {
      await run(1 / 60);
      const { states, restated } = registered.output;
      for (let n = 1; n <= restated[0]; n++) seen[restated[n]] = states[restated[n]];
      const view = viewOf(field);
      const bodies = t.bodies(field);
      for (let i = 0; i < 16; i++) {
        const body = bodies[i];
        const state = view.inCluster(i)
          ? PropState.CLUSTERED
          : view.flies(i)
            ? PropState.FLYING
            : view.holds(i)
              ? PropState.PILED
              : !body
                ? PropState.DORMANT
                : body.isSleeping()
                  ? PropState.ASLEEP
                  : PropState.MOVING;
        expect(seen[i]).toBe(state);
      }
    };
    for (let i = 0; i < 180; i++) await step();
    expect(registered.output.restated[0]).toBe(0);
    t.actions.dealt.push({
      kind: 'kick',
      shape: { kind: 'cylinder', base: [0, 0, 0], radius: UNIT, height: UNIT },
      velocity: [0, 3, 0],
      spread: 0,
      ballistic: false,
      serial: ++t.actions.serial,
    });
    for (let i = 0; i < 20; i++) await step();
    expect(seen.some((state) => state === PropState.FLYING)).toBe(true);
    t.props.retireProp(field, 3);
    for (let i = 0; i < 120; i++) await step();
    expect(seen[3]).toBe(PropState.DORMANT);
  });

  it('finds packed the flying plates that share a plate length of space with enough others', async () => {
    t = await propTestWorld([], UNIT);
    world = t.world;
    const count = 600;
    const { field } = leaves(count, 0.5);
    await run(1 / 60);
    const view = viewOf(field);
    const { packed } = t.field(field);
    const plate = 2 * LEAF.halfExtents[0] * UNIT;
    // About the origin, so that cells on both sides of it are met
    for (let i = 0; i < count; i++) {
      const at = [0, 1, 2].map((k) => (((i * 7919 * (k + 3)) % 997) / 997 - 0.5) * 6 * plate);
      view.loft(i, [at[0], at[1] + 20 * UNIT, at[2]], [0, 0, 0]);
    }
    await run(1 / 60);
    const shared = new Map<string, number[]>();
    for (let i = 0; i < count; i++) {
      if (!view.flies(i)) continue;
      const key = [0, 1, 2].map((k) => Math.floor(view.pose[i * 7 + k] / plate)).join();
      shared.set(key, [...(shared.get(key) ?? []), i]);
    }
    let crowded = 0;
    for (const together of shared.values()) {
      for (const i of together) expect(packed[i]).toBe(together.length >= 4 ? 1 : 0);
      if (together.length >= 4) crowded++;
    }
    expect(crowded).toBeGreaterThan(5);
    expect(crowded).toBeLessThan(shared.size);
  });
});
