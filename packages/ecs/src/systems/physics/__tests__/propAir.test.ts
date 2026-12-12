import { GLTF_DEFAULT_MATERIAL } from '@renderer/assets/GltfModel';
import { quat, vec3 } from 'gl-matrix';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  PropStrikesComponent,
  type StrikeCenter,
} from '../../../components/combat/PropStrikesComponent';
import { SkillSpawnsComponent } from '../../../components/combat/SkillSpawnsComponent';
import {
  type RigidPropKind,
  RigidPropsComponent,
} from '../../../components/physics/RigidPropsComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { WakeEmitterComponent } from '../../../components/physics/WakeEmitterComponent';
import type { World } from '../../../core/ecs/World';
import type { Vec3 } from '../../../types/types';
import { createRigidProps, scatterProps } from '../../../entities/rigidProps';
import { type PropTestWorld, propTestWorld } from './propTestWorld';
import {
  aeroForce,
  airAt,
  flightDrag,
  flyThroughAir,
  liftSpeed,
  peel,
  throwVelocity,
} from '../propAir';

const UNIT = 4;
const LEAF: RigidPropKind = {
  id: 'leaf',
  halfExtents: [0.04, 0.001, 0.025],
  mass: 0.001,
  air: 'plate',
  material: GLTF_DEFAULT_MATERIAL,
};
const BOX: RigidPropKind = {
  id: 'box',
  halfExtents: [0.06, 0.06, 0.06],
  mass: 0.3,
  air: 'body',
  material: GLTF_DEFAULT_MATERIAL,
};
const scratch = { normal: vec3.create(), along: vec3.create(), axis: vec3.create() };

describe('peel', () => {
  // 30 mg, 2.4 × 1.6 cm: a dry leaf, a layer of 6 mm in its heap
  const DRY = { halfExtents: [0.012, 0.0005, 0.008] as Vec3, mass: 3e-5, air: 'plate' as const };

  it("lifts a heap's top leaf once the air holds its weight, along the ground or up", () => {
    // Along the ground the suction holds it from about 1.6 m/s; straight up from about 1 m/s
    expect(peel(DRY, 1, [1.5, 0, 0], 0.006).time).toBe(Infinity);
    expect(peel(DRY, 1, [2, 0, 0], 0.006).time).toBeLessThan(0.1);
    expect(peel(DRY, 1, [0, 0.9, 0], 0.006).time).toBe(Infinity);
    expect(peel(DRY, 1, [0, 1.2, 0], 0.006).time).toBeLessThan(0.2);
    expect(liftSpeed(DRY, 1)).toBeCloseTo(1.03, 1);
  });

  it('lifts a well-exposed leaf in a wind that leaves a tucked-in one lying', () => {
    expect(peel(DRY, 1, [1.8, 0, 0], 0.006, 1.2, 0.6).time).toBe(Infinity);
    expect(peel(DRY, 1, [1.8, 0, 0], 0.006, 1.2, 1.6).time).toBeLessThan(0.1);
  });

  it("peels a stronger wind's leaf faster and sends it off faster", () => {
    const gust = peel(DRY, 1, [3, 0, 0], 0.006);
    const blast = peel(DRY, 1, [8, 0, 0], 0.006);
    expect(blast.time).toBeLessThan(gust.time);
    expect(blast.speed).toBeGreaterThan(gust.speed);
  });

  it('needs more wind for a bigger leaf: its weight grows as scale³, its face as scale²', () => {
    expect(liftSpeed(DRY, 2) / liftSpeed(DRY, 1)).toBeCloseTo(Math.SQRT2, 6);
  });
});

describe('flyThroughAir', () => {
  // In metres: a struck leaf of LEAF, broadside
  const rate = flightDrag(LEAF, 1, 1);

  it('falls through still air at the speed its broadside drag holds against its weight', () => {
    const position = vec3.create();
    const velocity = vec3.create();
    for (let i = 0; i < 300; i++) flyThroughAir(position, velocity, [0, 0, 0], rate, 9.81, 1 / 60);
    expect(-velocity[1]).toBeCloseTo(Math.sqrt(9.81 / rate), 2);
  });

  it("loses a strike's speed to the air within a few of its drag lengths, not a parabola", () => {
    const position = vec3.create();
    const velocity = vec3.fromValues(15, 3, 0);
    for (let i = 0; i < 60; i++) flyThroughAir(position, velocity, [0, 0, 0], rate, 9.81, 1 / 60);
    // A second on: a throw through no air would be 15 m out; drag holds it to about a metre and
    // a half, and its speed across is gone
    expect(position[0]).toBeGreaterThan(0.5);
    expect(position[0]).toBeLessThan(1.5);
    expect(Math.abs(velocity[0])).toBeLessThan(0.05);
  });

  it('is carried at the speed of the air it flies in, whatever the step', () => {
    for (const dt of [1 / 240, 1 / 15]) {
      const position = vec3.create();
      const velocity = vec3.fromValues(-10, 0, 0);
      for (let t = 0; t < 2; t += dt) flyThroughAir(position, velocity, [4, 0, 0], rate, 9.81, dt);
      expect(velocity[0]).toBeCloseTo(4, 2);
    }
  });

  it('agrees with aeroForce at full drag', () => {
    const force = vec3.create();
    const offset = vec3.create();
    // A flat leaf falling at 1 m/s in still air takes its whole face's pressure
    aeroForce(LEAF, quat.create(), [0, -UNIT, 0], [0, 0, 0], UNIT, 1, 1e-6, force, offset, scratch);
    const acceleration = force[1] / LEAF.mass;
    expect(acceleration).toBeCloseTo(flightDrag(LEAF, 1, UNIT) * UNIT * UNIT, 6);
  });
});

describe('aeroForce', () => {
  it('holds a falling flat leaf near its broadside terminal speed', () => {
    // Weight balances face pressure at v² = 2 m g / (ρ C A)
    const terminal = Math.sqrt((2 * 0.001 * 9.81) / (1.2 * 1.2 * 4 * 0.04 * 0.025));
    const force = vec3.create();
    aeroForce(
      LEAF,
      quat.create(),
      [0, -terminal * UNIT, 0],
      [0, 0, 0],
      UNIT,
      1,
      1 / 60,
      force,
      vec3.create(),
      scratch,
    );
    expect(force[1] / UNIT).toBeCloseTo(0.001 * 9.81, 5);
  });

  it('presses a tilted leaf along its normal, which lifts it in a level flow', () => {
    const tilted = quat.setAxisAngle(quat.create(), [0, 0, 1], Math.PI / 6);
    const force = vec3.create();
    aeroForce(
      LEAF,
      tilted,
      [0, 0, 0],
      [-4 * UNIT, 0, 0],
      UNIT,
      1,
      1 / 60,
      force,
      vec3.create(),
      scratch,
    );
    expect(force[1]).toBeGreaterThan(0);
  });

  it('never changes the prop’s velocity past the air’s within a frame', () => {
    const force = vec3.create();
    aeroForce(
      LEAF,
      quat.create(),
      [0, 0, 0],
      [0, 1000, 0],
      UNIT,
      1,
      1 / 60,
      force,
      vec3.create(),
      scratch,
    );
    expect((vec3.length(force) / LEAF.mass) * (1 / 60)).toBeLessThanOrEqual(1000 + 1e-6);
  });

  it('draws a leaf lying on the ground off it by the wind over it, not by its own sliding', () => {
    const lift = (velocity: [number, number, number], air: [number, number, number]) => {
      const force = vec3.create();
      aeroForce(
        LEAF,
        quat.create(),
        velocity,
        air,
        UNIT,
        1,
        1 / 60,
        force,
        vec3.create(),
        scratch,
        [0, 1, 0],
      );
      return force[1];
    };
    expect(lift([0, 0, 0], [3 * UNIT, 0, 0])).toBeGreaterThan(LEAF.mass * 9.81 * UNIT);
    expect(lift([3 * UNIT, 0, 0], [0, 0, 0])).toBe(0);
  });
});

describe('throwVelocity', () => {
  it('lands the throw where it aims, after the time asked', () => {
    const g = 9.81 * UNIT;
    const v = throwVelocity(vec3.create(), [3, 0, 1], [0, 0, 0], 0.5, g);
    const t = 0.5;
    expect(3 + v[0] * t).toBeCloseTo(0, 6);
    expect(v[1] * t - (g * t * t) / 2).toBeCloseTo(0, 6);
  });
});

describe('prop air', () => {
  let t: PropTestWorld;
  let world: World;

  beforeEach(async () => {
    t = await propTestWorld();
    world = t.world;
  });

  const bodiesOf = (kinds: RigidPropKind[], positions: [number, number, number][]) => {
    const entity = createRigidProps(world, {
      label: 'props',
      unit: UNIT,
      kinds,
      props: positions.map((position, kind) => ({ kind, position, rotation: [0, 0, 0, 1] })),
    });
    return () =>
      t.bodies(entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName));
  };

  it('lets fluttering leaves come to rest on the ground, still and asleep', async () => {
    const props = scatterProps({
      center: [0, 0, 0],
      radius: 3 * UNIT,
      height: UNIT,
      counts: [60],
      seed: 7,
    });
    const entity = createRigidProps(world, { label: 'leaves', unit: UNIT, kinds: [LEAF], props });
    for (let i = 0; i < 4 * 60; i++) await world.updateRender(1 / 60);
    const bodies = t.bodies(
      entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName),
    );
    // A torque the air left on a leaf the frame before would keep it spinning on the ground
    expect(bodies.filter((body) => !body.isSleeping())).toEqual([]);
  });

  it('lets a leaf flutter down far slower than a box falls', async () => {
    const bodies = bodiesOf(
      [LEAF, BOX],
      [
        [0, 12, 0],
        [3, 12, 0],
      ],
    );
    for (let i = 0; i < 30; i++) await world.updateRender(1 / 60);
    const [leaf, box] = bodies();
    expect(-leaf.linvel().y).toBeLessThan(3 * UNIT);
    expect(-box.linvel().y).toBeGreaterThan(4 * UNIT);
  });

  it('lifts a resting leaf off the ground under a passing wake, and barely stirs a box', async () => {
    const bodies = bodiesOf(
      [LEAF, BOX],
      [
        [0, 0.004, 0],
        [0, 0.24, 1],
      ],
    );
    for (let i = 0; i < 60; i++) await world.updateRender(1 / 60);
    const start = bodies().map((b) => ({ ...b.translation() }));
    // A foot-sized point running over the leaf along +x at 6 m/s, just above the ground
    const mover = world.createEntity('object');
    mover.addComponent(
      world.createComponent(Transform3DComponent, {
        position: [-4, 0.05 * UNIT, 0],
        scale: [UNIT, UNIT, UNIT],
      }),
    );
    mover.addComponent(
      world.createComponent(WakeEmitterComponent, {
        points: [{ local: [0, 0, 0], radius: 0.4 }],
      }),
    );
    world.addEntity(mover);
    const transform = mover.getComponent<Transform3DComponent>(Transform3DComponent.componentName);
    let highest = 0;
    for (let i = 0; i < 60; i++) {
      const [x, y, z] = transform.position;
      transform.setPosition([x + (6 * UNIT) / 60, y, z]);
      await world.updateRender(1 / 60);
      highest = Math.max(highest, bodies()[0].translation().y);
    }
    for (let i = 0; i < 60; i++) await world.updateRender(1 / 60);
    const [leaf, box] = bodies().map((b) => b.translation());
    const leafMoved = Math.hypot(leaf.x - start[0].x, leaf.z - start[0].z);
    const boxMoved = Math.hypot(box.x - start[1].x, box.z - start[1].z);
    // The air running over it draws it up (ground suction) and along
    expect(highest).toBeGreaterThan(0.03 * UNIT);
    expect(leafMoved).toBeGreaterThan(0.005 * UNIT);
    expect(boxMoved).toBeLessThan(0.002 * UNIT);
  });

  it('lifts resting leaves on a blast wave and scatters them outward, barely stirring a box', async () => {
    const bodies = bodiesOf(
      [LEAF, BOX],
      [
        [2 * UNIT, 0.004, 0],
        [0, 0.24, 2 * UNIT],
      ],
    );
    for (let i = 0; i < 60; i++) await world.updateRender(1 / 60);
    const start = bodies().map((b) => ({ ...b.translation() }));
    const caster = world.createEntity('object');
    caster.addComponent(
      world.createComponent(Transform3DComponent, {
        position: [0, 0, 0],
        scale: [UNIT, UNIT, UNIT],
      }),
    );
    const strikes = world.createComponent(PropStrikesComponent, undefined) as PropStrikesComponent;
    caster.addComponent(strikes);
    world.addEntity(caster);
    strikes.active.push({
      effect: { kind: 'blast', speed: 12, peak: 14, width: 1, reach: 6, center: 'caster' },
      dealt: false,
    });
    let highest = 0;
    for (let i = 0; i < 120; i++) {
      await world.updateRender(1 / 60);
      highest = Math.max(highest, bodies()[0].translation().y);
    }
    const [leaf, box] = bodies().map((b) => b.translation());
    // Out along +x, away from the blast, and off the ground on the way
    expect(leaf.x - start[0].x).toBeGreaterThan(0.2 * UNIT);
    expect(highest).toBeGreaterThan(0.05 * UNIT);
    expect(Math.hypot(box.x - start[1].x, box.z - start[1].z)).toBeLessThan(0.05 * UNIT);
  });

  // A blast struck by a caster standing at `at`, centered on `center`; its cast keeps a point
  // `landing` under the name `triggerpos`
  const blastFrom = (
    at: [number, number, number],
    center: StrikeCenter,
    landing?: [number, number, number],
  ) => {
    const caster = world.createEntity('object');
    caster.addComponent(
      world.createComponent(Transform3DComponent, { position: at, scale: [UNIT, UNIT, UNIT] }),
    );
    const strikes = world.createComponent(PropStrikesComponent, undefined) as PropStrikesComponent;
    caster.addComponent(strikes);
    const spawns = new SkillSpawnsComponent({
      bySkill: new Map(),
      library: {
        spawns: new Map(),
        effects: new Map(),
        loaded: new Map(),
        models: new Map(),
        durations: new Map(),
        values: new Map(),
      },
    });
    if (landing) spawns.context.set('triggerpos', [{ point: vec3.fromValues(...landing) }]);
    caster.addComponent(spawns);
    world.addEntity(caster);
    strikes.active.push({
      effect: { kind: 'blast', speed: 12, peak: 14, width: 1, reach: 6, center },
      dealt: false,
    });
  };

  it('blasts where the skill lands, not under its caster', async () => {
    const bodies = bodiesOf(
      [LEAF, LEAF],
      [
        [2 * UNIT, 0.004, 0],
        [-20 * UNIT, 0.004, 2 * UNIT],
      ],
    );
    for (let i = 0; i < 60; i++) await world.updateRender(1 / 60);
    const start = bodies().map((b) => ({ ...b.translation() }));
    blastFrom([-20 * UNIT, 0, 0], { context: 'triggerpos' }, [0, 0, 0]);
    for (let i = 0; i < 120; i++) await world.updateRender(1 / 60);
    const [near, under] = bodies().map((b) => b.translation());
    expect(near.x - start[0].x).toBeGreaterThan(0.2 * UNIT);
    expect(Math.hypot(under.x - start[1].x, under.z - start[1].z)).toBeLessThan(0.01 * UNIT);
  });

  it('sets no wave off from a center in the air', async () => {
    const bodies = bodiesOf([LEAF], [[2 * UNIT, 0.004, 0]]);
    for (let i = 0; i < 60; i++) await world.updateRender(1 / 60);
    const start = { ...bodies()[0].translation() };
    blastFrom([0, 3 * UNIT, 0], 'caster');
    for (let i = 0; i < 120; i++) await world.updateRender(1 / 60);
    const leaf = bodies()[0].translation();
    expect(Math.hypot(leaf.x - start.x, leaf.z - start.z)).toBeLessThan(0.01 * UNIT);
  });
});

describe('airAt', () => {
  const still = () => vec3.create();
  it('blows outward behind a blast wave’s front, fading to still air a width behind it', () => {
    const wave = { center: vec3.fromValues(0, 0, 0), front: 3, width: 1, peak: 10 };
    const at = (x: number) => airAt(vec3.create(), [x, 0, 0], [], [wave], 0, still, vec3.create());
    expect(at(2.999)[0]).toBeCloseTo(10, 1);
    expect(at(2.5)[0]).toBeCloseTo(5, 4);
    expect(vec3.length(at(1.9))).toBe(0);
    expect(vec3.length(at(3.1))).toBe(0);
    const diagonal = airAt(vec3.create(), [0, 2.5, 0], [], [wave], 0, still, vec3.create());
    expect(diagonal[1]).toBeCloseTo(5, 4);
  });
});
