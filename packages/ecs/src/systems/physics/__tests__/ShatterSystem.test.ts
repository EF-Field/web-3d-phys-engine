import { MESH_INSTANCE } from '@renderer/frame/types';
import { mat4 } from 'gl-matrix';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AnimatedModel } from '@animation/rig';
import type { ShardPattern } from '@renderer/geometry/shards/types';
import { AirFlowComponent } from '../../../components/physics/AirFlowComponent';
import { BreakableComponent, breakPattern } from '../../../components/physics/BreakableComponent';
import { PhysicsZoneComponent } from '../../../components/physics/PhysicsZoneComponent';
import { RigidPropsComponent } from '../../../components/physics/RigidPropsComponent';
import { ShardsComponent } from '../../../components/physics/ShardsComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import {
  dealAction,
  WorldActionsComponent,
} from '../../../components/physics/WorldActionsComponent';
import { InstanceRenderComponent } from '../../../components/rendering/InstanceRenderComponent';
import { SkeletonComponent } from '../../../components/rendering/SkeletonComponent';
import { World } from '../../../core/ecs/World';
import { createWorldEffect } from '../../../entities/areaEffects/worldEffect';
import { BurstSystem } from '../BurstSystem';
import { SpatialGridSystem } from '../SpatialGridSystem';
import { ShatterSystem } from '../ShatterSystem';

const UNIT = 4;
const MASS = 60;

// A column of ten cubes 10 cm across, 1 m high; the upper half on a node that rests 0.5 m up
function column() {
  const count = 10;
  const shards: ShardPattern = {
    count,
    centers: new Float32Array(count * 3).map((_, i) =>
      i % 3 === 1 ? (Math.floor(i / 3) + 0.5) / 10 : 0,
    ),
    rotations: new Float32Array(count * 4).map((_, i) => (i % 4 === 3 ? 1 : 0)),
    halfExtents: new Float32Array(count * 3).fill(0.05),
    volumes: new Float32Array(count).fill(0.001),
    nodes: new Int32Array(count).map((_, i) => (i < 5 ? 0 : 1)),
    colors: new Uint32Array(count).fill(0x336699),
  };
  const node = (translation: [number, number, number], children: number[]) => ({
    name: '',
    translation,
    rotation: [0, 0, 0, 1],
    scale: [1, 1, 1],
    children,
  });
  const model = { nodes: [node([0, 0, 0], [1]), node([0, 0.5, 0], [])], roots: [0] };
  return breakPattern(model as unknown as AnimatedModel, shards);
}

describe('ShatterSystem', () => {
  let world: World;
  let actions: WorldActionsComponent;
  let system: ShatterSystem;
  let grids: SpatialGridSystem;
  let zone: PhysicsZoneComponent;

  beforeEach(() => {
    (World as unknown as { instance: World | undefined }).instance = undefined;
    world = new World();
    actions = new WorldActionsComponent();
    actions.unit = UNIT;
    const scene = world.createEntity('object');
    scene.addComponent(actions);
    const flow = new AirFlowComponent();
    flow.field = { unit: UNIT } as NonNullable<AirFlowComponent['field']>;
    scene.addComponent(flow);
    zone = new PhysicsZoneComponent({ level: 'simulated', region: 'everywhere', priority: 1 });
    scene.addComponent(zone);
    world.addEntity(scene);
    grids = new SpatialGridSystem();
    world.addSystem(grids);
    grids.init();
    system = new ShatterSystem();
    world.addSystem(system);
  });

  function body(
    posed = [mat4.create(), mat4.fromTranslation(mat4.create(), [0, 0.5, 0])],
    threshold = 180,
  ) {
    const entity = world.createEntity('object');
    entity.addComponent(
      world.createComponent(Transform3DComponent, {
        position: [8, 0, 0],
        rotation: [0, 0, 0],
        scale: [UNIT, UNIT, UNIT],
      }),
    );
    const skeleton = world.createComponent(SkeletonComponent, {}) as SkeletonComponent;
    skeleton.worldMatrices = new Float32Array(posed.flatMap((m) => [...m]));
    entity.addComponent(skeleton);
    entity.addComponent(
      world.createComponent(BreakableComponent, {
        pattern: column(),
        mass: MASS,
        threshold,
        scatter: 1,
        energy: 0,
        density: 1000,
        lifetime: 12,
      }),
    );
    world.addEntity(entity);
    return entity;
  }

  // A blade of `mass` kg along z at height `y` metres, crossing the body along x at `speed` m/s
  function sweep(speed: number, mass = 20, y = 0.5) {
    const dt = 1 / 60;
    const half = (speed * dt * UNIT) / 2;
    const h = y * UNIT;
    dealAction(actions, {
      kind: 'sweep',
      strike: 1,
      mass,
      tier: 'attack',
      before: [8 - half, h, -2, 8 - half, h, 2],
      from: [8 + half, h, -2],
      to: [8 + half, h, 2],
      radius: 0.1,
      dt,
    });
  }

  function frame() {
    grids.update();
    system.update();
  }
  const fields = () => world.getEntitiesWithComponents([ShardsComponent]);
  const table = () =>
    fields()[0].getComponent<RigidPropsComponent>(RigidPropsComponent.componentName).table!;

  it('breaks a body a blow past its threshold reaches into its shards, where it stood', () => {
    const entity = body();
    const { id } = entity;
    frame();
    sweep(15);
    frame();
    expect(world.getEntityById(id)).toBeUndefined();
    expect(fields()).toHaveLength(1);
    const { positions, halfExtents, velocities } = table();
    expect(positions).toHaveLength(30);
    for (let i = 0; i < 10; i++) {
      expect(positions[3 * i]).toBeCloseTo(8, 4);
      expect(positions[3 * i + 1]).toBeCloseTo(((i + 0.5) / 10) * UNIT, 4);
    }
    for (const half of halfExtents) expect(half).toBeCloseTo(0.05, 4);
    const [batch] = fields()[0].getComponent<InstanceRenderComponent>(
      InstanceRenderComponent.componentName,
    ).batches;
    const { data } = batch.records as { data: Float32Array };
    expect(data[MESH_INSTANCE.params + 1]).toBe(0x336699);
    // All of them together carry on part of the impulse past what broke the body: 15 kg · 15 m/s
    // less that
    const along = velocities.reduce((sum, v, i) => sum + (i % 3 ? 0 : v), 0) / 10 / UNIT;
    expect(along).toBeGreaterThan(0);
    expect(along).toBeLessThan((15 * 15 - 180) / MASS);
  });

  it('holds together under a blow short of it, and one that passes it by', () => {
    const entity = body();
    frame();
    sweep(11);
    sweep(40, 20, 3);
    frame();
    expect(world.getEntityById(entity.id)).toBe(entity);
    expect(fields()).toHaveLength(0);
    // What it took shows for that frame
    const { withstood } = entity.getComponent<BreakableComponent>(BreakableComponent.componentName);
    expect(withstood).toBeGreaterThan(90);
    expect(withstood).toBeLessThan(180);
    frame();
    expect(
      entity.getComponent<BreakableComponent>(BreakableComponent.componentName).withstood,
    ).toBe(0);
  });

  it('breaks from the pose it is struck in', () => {
    body([mat4.create(), mat4.fromTranslation(mat4.create(), [0, 0.5, 1])]);
    frame();
    sweep(15, 20, 0.2);
    frame();
    const { positions } = table();
    expect(positions[3 * 2 + 2]).toBeCloseTo(0, 4);
    expect(positions[3 * 7 + 2]).toBeCloseTo(UNIT, 4);
  });

  it('does not break where physics is simple, nor by what was dealt before it came', () => {
    sweep(15);
    const entity = body();
    frame();
    zone.level = 'simple';
    sweep(15);
    frame();
    zone.level = 'simulated';
    frame();
    expect(world.getEntityById(entity.id)).toBe(entity);
  });

  it('breaks over or under where physics is simulated, not beside it', () => {
    const entity = body();
    frame();
    // A layer well over the body's head
    const region = (x: number) => ({
      kind: 'box' as const,
      center: [x, 100, 0] as [number, number, number],
      size: [4, 2, 4] as [number, number, number],
    });
    zone.region = region(20);
    sweep(15);
    frame();
    expect(world.getEntityById(entity.id)).toBe(entity);
    zone.region = region(8);
    sweep(15);
    frame();
    expect(fields()).toHaveLength(1);
  });

  it('breaks under a kick that moves it as a whole, not under a jolt of the ground', () => {
    const entity = body();
    const { id } = entity;
    frame();
    const kick = {
      kind: 'kick' as const,
      shape: { kind: 'sphere' as const, center: [8, 2, 0] as [number, number, number], radius: 6 },
      velocity: [0, 4, 0] as [number, number, number],
      spread: 0,
      ballistic: false,
    };
    dealAction(actions, { ...kick, jolt: { outward: 0, center: [8, 0, 0] } });
    frame();
    expect(world.getEntityById(id)).toBe(entity);
    dealAction(actions, kick);
    frame();
    expect(world.getEntityById(id)).toBeUndefined();
  });

  // Something of `mass` kg 5 cm about flying along x through height `y` metres at `speed` m/s
  function hit(mass: number, speed: number, y = 0.5) {
    dealAction(actions, {
      kind: 'blow',
      from: [6, y * UNIT, 0],
      to: [10, y * UNIT, 0],
      radius: 0.05 * UNIT,
      mass,
      velocity: [speed, 0, 0],
    });
  }

  it('breaks where a projectile hard enough meets it, and keeps what broke it', () => {
    const { id } = body();
    frame();
    hit(5, 20);
    hit(5, 200, 1.3);
    frame();
    expect(world.getEntityById(id)).toBeDefined();
    hit(5, 60);
    frame();
    expect(world.getEntityById(id)).toBeUndefined();
    const shards = fields()[0].getComponent<ShardsComponent>(ShardsComponent.componentName);
    expect(shards.of.id).toBe(id);
    // The two moving on as one: 5 kg and 60 kg at 60 m/s
    expect(shards.impulse).toBeCloseTo((60 * 5 * MASS) / (5 + MASS), 3);
    // It stops at the near face of the 10 cm column, 5 cm out itself
    expect(shards.point[0]).toBeGreaterThan(8 - 0.12 * UNIT);
    expect(shards.point[0]).toBeLessThan(8);
  });

  it("takes a blast's rush of air by its outline: a frail body breaks, a sturdy one does not", () => {
    const blast = () =>
      dealAction(actions, {
        kind: 'blast',
        shape: { kind: 'cylinder', base: [0, 0, 0], radius: 12, height: 2 * UNIT },
        impulse: 600,
        speed: 20,
      });
    const sturdy = body();
    frame();
    blast();
    frame();
    expect(world.getEntityById(sturdy.id)).toBe(sturdy);
    world.removeEntity(sturdy);
    // 0.1 m² of it 2 m off: half of 1.2 kg/m³ · 0.2 m³ of air at 20 m/s, some 2.4 N·s
    const frail = body(undefined, 1.5).id;
    frame();
    blast();
    frame();
    expect(world.getEntityById(frail)).toBeUndefined();
    expect(
      fields()[0].getComponent<ShardsComponent>(ShardsComponent.componentName).impulse,
    ).toBeCloseTo(2.4, 0);
  });

  it('shatters all a laid effect reaches, however sturdy and at any level of physics', () => {
    const bursts = new BurstSystem();
    world.addSystem(bursts);
    zone.level = 'simple';
    const { id } = body(undefined, 1e9);
    frame();
    const lay = (x: number) =>
      createWorldEffect(
        world,
        {
          kind: 'shatter',
          region: { kind: 'sphere', center: [0, 0.5, 0], radius: 1 },
          energy: 12.5,
        },
        { at: [x, 0, 0], unit: UNIT },
      );
    lay(20);
    bursts.update();
    frame();
    expect(world.getEntityById(id)).toBeDefined();
    lay(10);
    bursts.update();
    frame();
    expect(world.getEntityById(id)).toBeUndefined();
    // All the energy there is is the burst's own: 12.5 J a kilogram
    const squared = table().velocities.reduce((sum, v) => sum + (v / UNIT) ** 2, 0);
    expect(squared / 10).toBeCloseTo(25, 1);
  });
});
