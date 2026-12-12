import { Physics } from '@physics';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  type CastEffect,
  CastEffectsComponent,
} from '../../../components/combat/CastEffectsComponent';
import {
  MotionSourceComponent,
  realMotionForce,
} from '../../../components/combat/MotionSourceComponent';
import { WeaponBladeComponent } from '../../../components/combat/WeaponBladeComponent';
import { AirFlowComponent } from '../../../components/physics/AirFlowComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { WorldActionsComponent } from '../../../components/physics/WorldActionsComponent';
import { World } from '../../../core/ecs/World';
import { CastEffectSystem } from '../CastEffectSystem';

describe('CastEffectSystem', () => {
  let world: World;
  let out: WorldActionsComponent;
  let casts: CastEffectsComponent;
  let source: MotionSourceComponent;
  let body: Transform3DComponent;
  let weapon: Transform3DComponent;
  const dt = 1 / 60;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new CastEffectSystem());
    const scene = world.createEntity('object');
    out = new WorldActionsComponent();
    scene.addComponent(out);
    world.addEntity(scene);
    const host = world.createEntity('object');
    casts = new CastEffectsComponent();
    source = new MotionSourceComponent({
      mass: 60,
      volume: 0.065,
      height: 1.65,
      weaponMass: 6,
      force: realMotionForce(),
    });
    body = new Transform3DComponent({ position: [0, 0, 0] });
    host.addComponent(casts);
    host.addComponent(source);
    host.addComponent(body);
    world.addEntity(host);
    const held = world.createEntity('object');
    weapon = new Transform3DComponent({ position: [0, 1, 0] });
    held.addComponent(weapon);
    held.addComponent(
      new WeaponBladeComponent({
        host: host.id,
        from: [0, 0, 0],
        to: [0, 0, 1.2],
        radius: 0.075,
        normal: [1, 0, 0],
        thickness: 0.01,
      }),
    );
    world.addEntity(held);
  });

  const cast = (effect: CastEffect) => {
    const move = { effect, seconds: Infinity, dealt: false };
    casts.active.push(move);
    return move;
  };
  const sweep = (tier: 'attack' | 'skill', share: number): CastEffect => ({
    kind: 'sweep',
    tier,
    share,
    transfer: 0.7,
    lift: 2.5,
  });
  const total = () =>
    out.dealt.reduce(
      (sum, action) => sum + (action.kind === 'push' ? Math.hypot(...action.impulse) : 0),
      0,
    );
  const of = <K extends (typeof out.dealt)[number]['kind']>(kind: K) =>
    out.dealt.filter((action) => action.kind === kind) as Extract<
      (typeof out.dealt)[number],
      { kind: K }
    >[];

  it('deals nothing while no move is on and nothing moves', () => {
    world.updateRender(dt);
    weapon.setPosition([0.25, 1, 0]);
    world.updateRender(dt);
    expect(out.dealt).toHaveLength(0);
  });

  it('deals what a sweeping blade went through, frame by frame, up to the weapon’s momentum', () => {
    world.updateRender(dt);
    const move = cast(sweep('attack', 0.6));
    weapon.setPosition([0.25, 1, 0]);
    world.updateRender(dt);
    // What it hits, and the air it pushes
    expect(of('sweep')).toHaveLength(1);
    expect(of('sweep')[0]).toMatchObject({ transfer: 0.7, lift: 2.5, dt });
    expect(of('push')).toHaveLength(1);
    expect(total()).toBeCloseTo(Physics.Fluid.AIR_DENSITY * 1.2 * 0.15 * 0.25 * 15 * 0.6, 5);
    expect(out.live).toEqual([of('sweep')[0].move]);
    // A share far above a real blade's: the weapon's 6 kg at 15 m/s bounds what it gives
    out.dealt.length = 0;
    move.effect = sweep('attack', 1e4);
    casts.active[0] = { effect: sweep('attack', 1e4), seconds: Infinity, dealt: false };
    for (let i = 2; i < 10; i++) {
      weapon.setPosition([0.25 * i, 1, 0]);
      world.updateRender(dt);
    }
    expect(total()).toBeCloseTo(90, 3);
  });

  it('meets the air with the blade’s thickness when it cuts edge first', () => {
    world.updateRender(dt);
    cast(sweep('attack', 0.6));
    // Along y: across the blade in its flat side, so its 1 cm edge goes first
    weapon.setPosition([0, 1.25, 0]);
    world.updateRender(dt);
    expect(total()).toBeCloseTo(Physics.Fluid.AIR_DENSITY * 1.2 * 0.01 * 0.25 * 15 * 0.6, 6);
  });

  it('gives the air a walking body’s drag, none to air keeping pace, none where it was put', () => {
    world.updateRender(dt);
    body.setPosition([0.05, 0, 0]);
    world.updateRender(dt);
    const width = Math.sqrt(0.065 / 1.65);
    expect(total()).toBeCloseTo(Physics.Fluid.AIR_DENSITY * width * 1.65 * 0.05 * 3 * 0.5, 6);
    out.dealt.length = 0;
    body.setPosition([20, 0, 0]);
    world.updateRender(dt);
    expect(out.dealt).toHaveLength(0);
    const scene = world.createEntity('object');
    const flow = new AirFlowComponent();
    // One cell of air moving along x at the walk's speed
    flow.field = {
      unit: 1,
      origin: [-10, -10, -10],
      cellSize: 40,
      nx: 1,
      ny: 1,
      nz: 1,
      u: [3, 3],
      v: [0, 0],
      w: [0, 0],
      density: [Physics.Fluid.AIR_DENSITY],
      wind: [3, 0, 0],
      ambientDensity: Physics.Fluid.AIR_DENSITY,
    };
    scene.addComponent(flow);
    world.addEntity(scene);
    body.setPosition([20.05, 0, 0]);
    world.updateRender(dt);
    expect(total()).toBeCloseTo(0, 9);
  });

  it('scales a sweep by the character’s strike force and its tier’s power, never the walk', () => {
    source.force = { ...realMotionForce(), strike: 2, power: { attack: 1, skill: 3, ultimate: 5 } };
    world.updateRender(dt);
    cast(sweep('skill', 0.6));
    weapon.setPosition([0.25, 1, 0]);
    world.updateRender(dt);
    expect(total()).toBeCloseTo(6 * Physics.Fluid.AIR_DENSITY * 1.2 * 0.15 * 0.25 * 15 * 0.6, 5);
    out.dealt.length = 0;
    casts.active.length = 0;
    body.setPosition([0.05, 0, 0]);
    world.updateRender(dt);
    const width = Math.sqrt(0.065 / 1.65);
    expect(total()).toBeCloseTo(Physics.Fluid.AIR_DENSITY * width * 1.65 * 0.05 * 3 * 0.5, 6);
  });

  it('sets off a blast around the caster once, its energy times the impact force', () => {
    source.force = { ...realMotionForce(), impact: 2, power: { attack: 1, skill: 1, ultimate: 4 } };
    world.updateRender(dt);
    cast({ kind: 'blast', tier: 'ultimate', center: 'caster', radius: 2, speed: 5 });
    world.updateRender(dt);
    world.updateRender(dt);
    const blasts = of('blast');
    expect(blasts).toHaveLength(1);
    expect(blasts[0].shape).toEqual({ kind: 'cylinder', base: [0, 0, 0], radius: 2, height: 1 });
    expect(blasts[0].speed).toBeCloseTo(5 * Math.sqrt(8), 9);
    const air = Physics.Fluid.AIR_DENSITY * Math.PI * 4;
    expect(blasts[0].impulse).toBeCloseTo(air * blasts[0].speed, 6);
  });

  it('gives a landing the speed the character came down at', () => {
    body.setPosition([0, 2, 0]);
    world.updateRender(dt);
    body.setPosition([0, 2 - 8 * dt, 0]);
    world.updateRender(dt);
    cast({ kind: 'landing', tier: 'attack', radius: 2, share: 0.1 });
    world.updateRender(dt);
    world.updateRender(dt);
    const blasts = of('blast');
    expect(blasts).toHaveLength(1);
    const air = Physics.Fluid.AIR_DENSITY * Math.PI * 4;
    expect(0.5 * air * blasts[0].speed ** 2).toBeCloseTo(0.1 * 0.5 * 66 * 64, 3);
  });

  it('places the held effects anew every frame and deals a kick once, in world units', () => {
    out.unit = 2;
    body.setPosition([4, 0, -2]);
    const area = { center: 'caster' as const, radius: 3, height: 2, above: 1 };
    cast({ kind: 'draw', area, speed: 6 }).seconds = 0.4;
    cast({ kind: 'kick', area, velocity: [0, -12, 0] });
    world.updateRender(dt);
    world.updateRender(dt);
    const shape = { kind: 'cylinder', base: [4, 2, -2], radius: 6, height: 4 };
    expect(out.held).toEqual([
      { kind: 'draw', move: expect.any(Number), shape, speed: 6, seconds: 0.4 },
    ]);
    expect(of('kick')).toEqual([{ kind: 'kick', shape, velocity: [0, -12, 0], serial: 1 }]);
    casts.active.length = 0;
    world.updateRender(dt);
    expect(out.held).toHaveLength(0);
    expect(out.live).toHaveLength(0);
  });
});
