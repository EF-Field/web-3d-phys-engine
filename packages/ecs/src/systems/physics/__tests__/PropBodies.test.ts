import { GLTF_DEFAULT_MATERIAL, type GLTFModel } from '@renderer/assets/GltfModel';
import { mat4 } from 'gl-matrix';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CastEffectsComponent } from '../../../components/combat/CastEffectsComponent';
import { ColliderComponent } from '../../../components/physics/ColliderComponent';
import type { RigidPropKind } from '../../../components/physics/RigidPropsComponent';
import { RigidPropsComponent } from '../../../components/physics/RigidPropsComponent';
import {
  SIMPLE_PHYSICS,
  SimplePhysicsComponent,
} from '../../../components/physics/SimplePhysicsComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { InstanceRenderComponent } from '../../../components/rendering/InstanceRenderComponent';
import type { Entity } from '../../../core/ecs/Entity';
import type { World } from '../../../core/ecs/World';
import { createForceFieldEntity } from '../../../entities/areaEffects/forceField';
import { createRigidProps } from '../../../entities/rigidProps';
import { attachWeaponBlade, weaponBladeOf } from '../../../entities/weaponBlade';
import type { CollisionWorldSystem } from '../CollisionWorldSystem';
import type { LocalPropBackend } from '../props/backend';
import { type PropTestWorld, propTestWorld } from './propTestWorld';

const UNIT = 4;
const CUBE: RigidPropKind = {
  id: 'cube',
  halfExtents: [0.1, 0.1, 0.1],
  mass: 1,
  air: 'body',
  material: GLTF_DEFAULT_MATERIAL,
};

describe('prop bodies', () => {
  let t: PropTestWorld;
  let world: World;
  let collision: CollisionWorldSystem;

  const run = (seconds: number) => t.run(seconds);
  const bodiesOf = (entity: Entity) =>
    t.present(entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName));

  beforeEach(async () => {
    t = await propTestWorld([], UNIT);
    world = t.world;
    collision = t.collision;
  });

  const field = (positions: [number, number, number][]): Entity =>
    createRigidProps(world, {
      label: 'props',
      unit: UNIT,
      kinds: [CUBE],
      props: positions.map((position) => ({ kind: 0, position, rotation: [0, 0, 0, 1] })),
    });

  it('drops props onto the floor, at the gravity of the world’s scale, and writes their poses', async () => {
    const entity = field([[0, 10, 0]]);
    await world.updateRender(1 / 60);
    const body = bodiesOf(entity)[0];
    // Half a second of free fall: g t² / 2 metres, in world units
    await run(0.5 - 1 / 60);
    expect(10 - body.translation().y).toBeCloseTo((9.81 * UNIT * 0.25) / 2, 0);
    await run(2);
    expect(body.translation().y).toBeCloseTo(0.1 * UNIT, 1);
    expect(body.isSleeping() || Math.hypot(body.linvel().x, body.linvel().y) < 0.05).toBe(true);
    const { records } = entity.getComponent<InstanceRenderComponent>(
      InstanceRenderComponent.componentName,
    ).batches[0];
    // Row 1's translation is the body's height
    expect(records.kind === 'upload' && records.data[7]).toBeCloseTo(body.translation().y, 4);
  });

  it('lets a moving character’s body shove props aside, and never blocks it', async () => {
    const entity = field([[0, 0.1 * UNIT, 0]]);
    const character = world.createEntity('object');
    character.addComponent(
      world.createComponent(ColliderComponent, {
        shape3D: { kind: 'capsule', radius: 0.35 * UNIT, height: 1.7 * UNIT },
      }),
    );
    world.addEntity(character);
    await run(0.5);
    const body = bodiesOf(entity)[0];
    // Walk the body through where the cube rests
    let feet: [number, number, number] = [-6, 0, 0];
    for (let i = 0; i < 60; i++) {
      const move = collision.moveCharacter(character, feet, [0.2, 0, 0], true)!;
      feet = move.feet as [number, number, number];
      await world.updateRender(1 / 60);
    }
    expect(feet[0]).toBeGreaterThan(5.9);
    const at = body.translation();
    expect(Math.hypot(at.x, at.z)).toBeGreaterThan(0.35 * UNIT);
  });

  it('frees a field’s bodies with its entity', async () => {
    const entity = field([
      [0, 1, 0],
      [1, 1, 0],
    ]);
    await run(2 / 60);
    const simulation = (t.props.simulation as LocalPropBackend).simulation.world;
    expect(simulation.colliderCount).toBe(3);
    world.removeEntity(entity);
    await run(2 / 60);
    expect(simulation.colliderCount).toBe(1);
  });

  it('draws the props within an attractor’s reach to its core in the air, and none beyond', async () => {
    const entity = field([
      [6, 0.1 * UNIT, 0],
      [-4, 0.1 * UNIT, 4],
      [0, 0.1 * UNIT, -7],
      [40, 0.1 * UNIT, 0],
    ]);
    const caster = world.createEntity('object');
    caster.addComponent(
      world.createComponent(Transform3DComponent, {
        position: [0, 0, 0],
        scale: [UNIT, UNIT, UNIT],
      }),
    );
    const strikes = world.createComponent(CastEffectsComponent, undefined) as CastEffectsComponent;
    caster.addComponent(strikes);
    world.addEntity(caster);
    await run(0.3);
    const bodies = bodiesOf(entity);
    const distance = (i: number) =>
      Math.hypot(bodies[i].translation().x, bodies[i].translation().z);
    const before = bodies.map((_, i) => distance(i));
    // 3 m reach at the caster's scale: the fourth cube, 10 m out, stays
    strikes.active.push({
      effect: {
        kind: 'lay',
        center: 'caster',
        above: 1,
        effect: {
          kind: 'field',
          region: { kind: 'cylinder', base: [0, -1, 0], radius: 3, height: 2 },
          law: { kind: 'radial', strength: -3 * 9.81, core: 0.1 },
          damping: 2,
          seconds: 3,
        },
      },
      seconds: 3,
      dealt: false,
    });
    await run(1.5);
    for (let i = 0; i < 3; i++) {
      expect(distance(i)).toBeLessThan(before[i] * 0.5);
      expect(bodies[i].translation().y).toBeGreaterThan(0.5 * UNIT);
    }
    expect(distance(3)).toBeCloseTo(before[3], 3);
  });

  it('lets a swinging blade hit each prop it passes through once, carrying it along', async () => {
    const entity = field([[0, 0.1 * UNIT, 0]]);
    const wielder = world.createEntity('object');
    const strikes = world.createComponent(CastEffectsComponent, undefined) as CastEffectsComponent;
    wielder.addComponent(strikes);
    // A simple level whose strikes throw what they hit up
    wielder.addComponent(
      new SimplePhysicsComponent({
        ...SIMPLE_PHYSICS,
        sweep: { ...SIMPLE_PHYSICS.sweep, attack: { transfer: 0.7, lift: 2 } },
      }),
    );
    world.addEntity(wielder);
    // A 1 m blade lying along z, a hand's breadth above the floor, swung along x across the cube
    const weapon = world.createEntity('object');
    const transform = world.createComponent(Transform3DComponent, {
      position: [-2, 0, 0],
      scale: [UNIT, UNIT, UNIT],
    }) as Transform3DComponent;
    weapon.addComponent(transform);
    attachWeaponBlade(world, weapon, wielder.id, {
      from: [0, 0.1, -0.5],
      to: [0, 0.1, 0.5],
      radius: 0.02,
      normal: [1, 0, 0],
      thickness: 0.01,
    });
    world.addEntity(weapon);
    await run(0.3);
    const body = bodiesOf(entity)[0];
    const strike = {
      effect: { kind: 'sweep', tier: 'attack', share: 0 } as const,
      seconds: Infinity,
      dealt: false,
    };
    strikes.active.push(strike);
    // 0.5 units a frame: 30 units a second
    for (let i = 0; i < 8; i++) {
      transform.position[0] += 0.5;
      await world.updateRender(1 / 60);
    }
    await run(2 / 60);
    const at = body.translation();
    expect(at.x).toBeGreaterThan(0.5);
    expect(at.y).toBeGreaterThan(0.1 * UNIT + 0.1);
    // Back through it: the strike hit it already, and it flies on
    for (let i = 0; i < 4; i++) {
      transform.position[0] -= 2;
      await world.updateRender(1 / 60);
    }
    await run(2 / 60);
    expect(body.linvel().x).toBeGreaterThan(0);
  });

  it('keeps simulating while a striking blade slides along itself and shrinks to nothing', async () => {
    const failures = vi.spyOn(console, 'error');
    const entity = field([[0, 0.1 * UNIT, 0]]);
    const wielder = world.createEntity('object');
    const strikes = world.createComponent(CastEffectsComponent, undefined) as CastEffectsComponent;
    wielder.addComponent(strikes);
    world.addEntity(wielder);
    const weapon = world.createEntity('object');
    const transform = world.createComponent(Transform3DComponent, {
      position: [-1, 0, 0],
      scale: [UNIT, UNIT, UNIT],
    }) as Transform3DComponent;
    weapon.addComponent(transform);
    attachWeaponBlade(world, weapon, wielder.id, {
      from: [0, 0.1, -0.5],
      to: [0, 0.1, 0.5],
      radius: 0.02,
      normal: [1, 0, 0],
      thickness: 0.01,
    });
    world.addEntity(weapon);
    await run(0.3);
    strikes.active.push({
      effect: { kind: 'sweep', tier: 'attack', share: 0 },
      seconds: Infinity,
      dealt: false,
    });
    // Slid along itself, a hair to the side: a sliver of a quad
    transform.position[0] += 1e-3;
    transform.position[2] += 0.5;
    await world.updateRender(1 / 60);
    // Shrinking to a point across the cube, then a point for a few frames
    for (let i = 0; i < 6; i++) {
      transform.position[0] += 0.5;
      const scale = UNIT * Math.max(0, 1 - (i + 1) / 2);
      for (let k = 0; k < 3; k++) transform.scale[k] = scale;
      await world.updateRender(1 / 60);
    }
    await run(0.2);
    const at = bodiesOf(entity)[0].translation();
    expect([at.x, at.y, at.z].every(Number.isFinite)).toBe(true);
    expect(failures).not.toHaveBeenCalled();
    failures.mockRestore();
  });

  it.each([30, 60] as const)(
    'swings a body about an attractor no wider, at %i ticks a second',
    async (rate) => {
      // At 30 a call is two steps: the force has to be worked out again for the second
      t.props.rate = rate;
      const at: [number, number, number] = [0, 3 * UNIT, 0];
      // Heavy for its size: the air does not slow it
      const heavy: RigidPropKind = { ...CUBE, mass: 400 };
      const entity = createRigidProps(world, {
        label: 'weight',
        unit: UNIT,
        kinds: [heavy],
        props: [{ kind: 0, position: [0.2 * UNIT, at[1], 0], rotation: [0, 0, 0, 1] }],
      });
      createForceFieldEntity(world, {
        at,
        region: { kind: 'sphere', center: [0, 0, 0], radius: 8 * UNIT },
        law: { kind: 'radial', strength: -360, core: 0.5, falloff: 'inverseSquare' },
        damping: 0,
      });
      let widest = 0;
      let late = 0;
      for (let s = 0; s < 6; s += 1 / rate) {
        await t.run(1 / rate, 1 / rate);
        const p = bodiesOf(entity)[0].translation();
        const away = Math.hypot(p.x - at[0], p.y - at[1], p.z - at[2]) / UNIT;
        widest = Math.max(widest, away);
        if (s > 5) late = Math.max(late, away);
      }
      // It was let go 0.2 m out: it swings that wide, no wider, and still does
      expect(widest).toBeLessThan(0.23);
      expect(late).toBeGreaterThan(0.15);
    },
  );
});

describe('weaponBladeOf', () => {
  it('takes the long axis of a rigid model’s placed bounds, as thick as it is across', () => {
    const model = {
      instances: [
        {
          meshIndex: 0,
          node: 0,
          // Moved up 1 along y
          worldMatrix: mat4.fromTranslation(mat4.create(), [0, 1, 0]),
        },
      ],
      meshes: [
        {
          primitives: [
            { geometry: { bounds: { min: [-0.05, 0, -0.02], max: [0.05, 1.2, 0.02] } } },
          ],
        },
      ],
    } as unknown as GLTFModel;
    const blade = weaponBladeOf(model)!;
    expect(blade.from[0]).toBeCloseTo(0);
    expect(blade.from[1]).toBeCloseTo(1);
    expect(blade.to[1]).toBeCloseTo(2.2);
    expect(blade.radius).toBeCloseTo(0.05);
    expect(blade.normal).toEqual([0, 0, 1]);
    expect(blade.thickness).toBeCloseTo(0.04);
  });

  it('has none for a model posed by its own skeleton', () => {
    const model = {
      instances: [{ meshIndex: 0, node: 0, skinIndex: 0, worldMatrix: mat4.create() }],
      meshes: [{ primitives: [{ geometry: { bounds: { min: [0, 0, 0], max: [1, 1, 1] } } }] }],
    } as unknown as GLTFModel;
    expect(weaponBladeOf(model)).toBeUndefined();
  });
});
