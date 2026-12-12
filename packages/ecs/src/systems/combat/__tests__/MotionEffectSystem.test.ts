import { Physics } from '@physics';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  type CastEffect,
  CastEffectsComponent,
} from '../../../components/combat/CastEffectsComponent';
import {
  MotionSourceComponent,
  realMotionGain,
} from '../../../components/combat/MotionSourceComponent';
import { WeaponBladeComponent } from '../../../components/combat/WeaponBladeComponent';
import { AirFlowComponent } from '../../../components/physics/AirFlowComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { WorldActionsComponent } from '../../../components/physics/WorldActionsComponent';
import { World } from '../../../core/ecs/World';
import { MotionEffectSystem } from '../MotionEffectSystem';

describe('MotionEffectSystem', () => {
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
    world.addSystem(new MotionEffectSystem());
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
      gain: realMotionGain(),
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
    expect(total()).toBeCloseTo(Physics.const.AIR_DENSITY * 1.2 * 0.15 * 0.25 * 15 * 0.6, 5);
    expect(out.sweeping).toEqual([of('sweep')[0].strike]);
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
    expect(total()).toBeCloseTo(Physics.const.AIR_DENSITY * 1.2 * 0.01 * 0.25 * 15 * 0.6, 6);
  });

  it('gives the air a walking body’s drag, none to air keeping pace, none where it was put', () => {
    world.updateRender(dt);
    body.setPosition([0.05, 0, 0]);
    world.updateRender(dt);
    const width = Math.sqrt(0.065 / 1.65);
    expect(total()).toBeCloseTo(Physics.const.AIR_DENSITY * width * 1.65 * 0.05 * 3 * 0.5, 6);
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
      density: [Physics.const.AIR_DENSITY],
      wind: [3, 0, 0],
      ambientDensity: Physics.const.AIR_DENSITY,
    };
    scene.addComponent(flow);
    world.addEntity(scene);
    body.setPosition([20.05, 0, 0]);
    world.updateRender(dt);
    expect(total()).toBeCloseTo(0, 9);
  });

  it('scales a sweep by the character’s strike gain and its tier’s gain, never the walk', () => {
    source.gain = { ...realMotionGain(), strike: 2, tier: { attack: 1, skill: 3, ultimate: 5 } };
    world.updateRender(dt);
    cast(sweep('skill', 0.6));
    weapon.setPosition([0.25, 1, 0]);
    world.updateRender(dt);
    expect(total()).toBeCloseTo(6 * Physics.const.AIR_DENSITY * 1.2 * 0.15 * 0.25 * 15 * 0.6, 5);
    out.dealt.length = 0;
    casts.active.length = 0;
    body.setPosition([0.05, 0, 0]);
    world.updateRender(dt);
    const width = Math.sqrt(0.065 / 1.65);
    expect(total()).toBeCloseTo(Physics.const.AIR_DENSITY * width * 1.65 * 0.05 * 3 * 0.5, 6);
  });

  it('sets off an impact around the caster once, as heavy as its move and the impact gain', () => {
    source.gain = { ...realMotionGain(), impact: 2, tier: { attack: 1, skill: 1, ultimate: 4 } };
    world.updateRender(dt);
    cast({ kind: 'impact', center: 'caster', scale: 0.5 });
    world.updateRender(dt);
    world.updateRender(dt);
    const blasts = of('blast');
    expect(blasts).toHaveLength(1);
    const { base, radius, height } = blasts[0].shape;
    expect(base).toEqual([0, 0, 0]);
    // Half its weight, with its weapon, through its height, twice over
    const energy = 0.5 * 66 * Physics.const.GRAVITY * 1.65 * 2;
    const air = Physics.const.AIR_DENSITY * Math.PI * radius * radius * height;
    expect(0.5 * air * blasts[0].speed ** 2).toBeCloseTo(energy, 6);
    expect(blasts[0].impulse).toBeCloseTo(air * blasts[0].speed, 6);
  });
});
