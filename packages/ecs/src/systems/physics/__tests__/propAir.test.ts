import { Physics } from '@physics';
import { GLTF_DEFAULT_MATERIAL } from '@renderer/assets/GltfModel';
import { quat, vec3 } from 'gl-matrix';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  type CastCenter,
  type CastEffect,
  CastEffectsComponent,
} from '../../../components/combat/CastEffectsComponent';
import {
  MotionSourceComponent,
  realMotionGain,
} from '../../../components/combat/MotionSourceComponent';
import { SkillSpawnsComponent } from '../../../components/combat/SkillSpawnsComponent';
import {
  type RigidPropKind,
  RigidPropsComponent,
} from '../../../components/physics/RigidPropsComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { WakeEmitterComponent } from '../../../components/physics/WakeEmitterComponent';
import type { Entity } from '../../../core/ecs/Entity';
import type { World } from '../../../core/ecs/World';
import type { Vec3 } from '../../../types/types';
import { createRigidProps, scatterProps } from '../../../entities/rigidProps';
import { type PropTestWorld, propTestWorld } from './propTestWorld';
import { aeroForce, airAt, type BlastWave, flightDrag, liftSpeed, peel } from '../propAir';

// A caster of 10 kg, 1 m tall, landing from IMPACT_DROP m: the energy that sets the air within
// 1 m going at 14 m/s, all of it the air's
const IMPACTOR = {
  mass: 10,
  volume: 0.01,
  height: 1,
  weaponMass: 0,
  jumpHeight: 1,
  gain: { ...realMotionGain(), ground: 0 },
};
const IMPACT_DROP =
  (Physics.const.AIR_DENSITY * Math.PI * 0.5 * 0.5 * 14 ** 2) / (10 * Physics.const.GRAVITY);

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
const scratch = {
  flow: vec3.create(),
  normal: vec3.create(),
  along: vec3.create(),
  axis: vec3.create(),
};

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

describe('a leaf flying through the air', () => {
  // In metres: a struck leaf of LEAF, broadside
  const rate = flightDrag(LEAF, 1, 1);

  it("loses a strike's speed to the air within a few of its drag lengths, not a parabola", () => {
    const position = vec3.create();
    const velocity = vec3.fromValues(15, 3, 0);
    for (let i = 0; i < 60; i++)
      Physics.Fluid.flyThroughAir(position, velocity, [0, 0, 0], rate, 9.81, 1 / 60);
    // A second on: a throw through no air would be 15 m out; drag holds it to about a metre and
    // a half, and its speed across is gone
    expect(position[0]).toBeGreaterThan(0.5);
    expect(position[0]).toBeLessThan(1.5);
    expect(Math.abs(velocity[0])).toBeLessThan(0.05);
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

describe('prop air', () => {
  let t: PropTestWorld;
  let world: World;

  beforeEach(async () => {
    t = await propTestWorld([], UNIT);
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
      t.present(entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName));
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
    const bodies = t.present(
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
    const strikes = world.createComponent(CastEffectsComponent, undefined) as CastEffectsComponent;
    caster.addComponent(strikes);
    caster.addComponent(new MotionSourceComponent(IMPACTOR));
    world.addEntity(caster);
    await land(caster, [0, 0, 0]);
    strikes.active.push({
      effect: landing('caster'),
      seconds: Infinity,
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

  it('throws a box resting near an impact up and away as the ground’s wave passes, however heavy', async () => {
    const bodies = bodiesOf([BOX], [[0.4 * UNIT, 0.24, 0]]);
    for (let i = 0; i < 60; i++) await world.updateRender(1 / 60);
    const start = { ...bodies()[0].translation() };
    const caster = world.createEntity('object');
    caster.addComponent(
      world.createComponent(Transform3DComponent, {
        position: [0, 0, 0],
        scale: [UNIT, UNIT, UNIT],
      }),
    );
    const strikes = world.createComponent(CastEffectsComponent, undefined) as CastEffectsComponent;
    caster.addComponent(strikes);
    // The whole impact into the ground
    caster.addComponent(
      new MotionSourceComponent({ ...IMPACTOR, gain: { ...realMotionGain(), ground: 1 } }),
    );
    world.addEntity(caster);
    await land(caster, [0, 0, 0]);
    strikes.active.push({
      effect: landing('caster'),
      seconds: Infinity,
      dealt: false,
    });
    let highest = start.y;
    for (let i = 0; i < 60; i++) {
      await world.updateRender(1 / 60);
      highest = Math.max(highest, bodies()[0].translation().y);
    }
    // The ground at 0.4 m moving at about 1.2 m/s in the wave, 0.85 of it up: a hop of some 4 cm
    expect(highest - start.y).toBeGreaterThan(0.025 * UNIT);
    expect(highest - start.y).toBeLessThan(0.06 * UNIT);
    expect(bodies()[0].translation().x - start.x).toBeGreaterThan(0);
  });

  // The caster's body hitting the ground at `center`
  const landing = (center: CastCenter): CastEffect => ({
    kind: 'lay',
    center,
    ground: 0.5,
    effect: { kind: 'blast', energy: { of: 'fall' } },
  });

  // The caster comes down onto `at` from IMPACT_DROP over its last frames
  const land = async (caster: Entity, at: [number, number, number]) => {
    const transform = caster.getComponent<Transform3DComponent>(Transform3DComponent.componentName);
    for (const k of [0, 2, 1, 0]) {
      transform.setPosition([at[0], at[1] + (k * IMPACT_DROP * UNIT) / 2, at[2]]);
      await world.updateRender(1 / 60);
    }
  };

  // A blast struck by a caster landing at `at`, centered on `center`; its cast keeps a point
  // `kept` under the name `triggerpos`
  const blastFrom = async (
    at: [number, number, number],
    center: CastCenter,
    kept?: [number, number, number],
  ) => {
    const caster = world.createEntity('object');
    caster.addComponent(
      world.createComponent(Transform3DComponent, { position: at, scale: [UNIT, UNIT, UNIT] }),
    );
    const strikes = world.createComponent(CastEffectsComponent, undefined) as CastEffectsComponent;
    caster.addComponent(strikes);
    const spawns = new SkillSpawnsComponent({
      bySkill: new Map(),
      library: {
        spawns: new Map(),
        effects: new Map(),
        loaded: new Map(),
        models: new Map(),
        rendererVfx: new Map(),
        durations: new Map(),
        values: new Map(),
      },
    });
    if (kept) spawns.context.set('triggerpos', [{ point: vec3.fromValues(...kept) }]);
    caster.addComponent(spawns);
    caster.addComponent(new MotionSourceComponent(IMPACTOR));
    world.addEntity(caster);
    await land(caster, at);
    strikes.active.push({
      effect: landing(center),
      seconds: Infinity,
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
    await blastFrom([-20 * UNIT, 0, 0], { context: 'triggerpos' }, [0, 0, 0]);
    for (let i = 0; i < 120; i++) await world.updateRender(1 / 60);
    const [near, under] = bodies().map((b) => b.translation());
    expect(near.x - start[0].x).toBeGreaterThan(0.2 * UNIT);
    expect(Math.hypot(under.x - start[1].x, under.z - start[1].z)).toBeLessThan(0.01 * UNIT);
  });

  it('sets no wave off from a center in the air', async () => {
    const bodies = bodiesOf([LEAF], [[2 * UNIT, 0.004, 0]]);
    for (let i = 0; i < 60; i++) await world.updateRender(1 / 60);
    const start = { ...bodies()[0].translation() };
    await blastFrom([0, 3 * UNIT, 0], 'caster');
    for (let i = 0; i < 120; i++) await world.updateRender(1 / 60);
    const leaf = bodies()[0].translation();
    expect(Math.hypot(leaf.x - start.x, leaf.z - start.z)).toBeLessThan(0.01 * UNIT);
  });
});

describe('airAt', () => {
  const blown = (point: [number, number, number], wave: BlastWave) => {
    const out = vec3.create();
    airAt(out, point, [], [wave]);
    return out;
  };
  it('blows out along the ground behind a blast wave’s front, fading to still air a width behind it', () => {
    const wave = { center: vec3.fromValues(0, 0, 0), front: 3, width: 1, peak: 10, depth: 0.5 };
    const at = (x: number) => blown([x, 0, 0], wave);
    expect(at(2.999)[0]).toBeCloseTo(10, 1);
    expect(at(2.5)[0]).toBeCloseTo(5, 4);
    expect(vec3.length(at(1.9))).toBe(0);
    expect(vec3.length(at(3.1))).toBe(0);
    // Over the ring its air keeps along the ground, slower higher up and still half a width up;
    // straight over the blast none goes up
    const over = (y: number) => blown([2.5, y, 0], wave);
    expect(over(0.25)[0]).toBeCloseTo(2.5, 4);
    expect(over(0.25)[1]).toBe(0);
    expect(vec3.length(over(0.5))).toBe(0);
    const above = blown([0, 2.5, 0], wave);
    expect(vec3.length(above)).toBe(0);
  });
});
