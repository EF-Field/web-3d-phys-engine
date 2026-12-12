import { Physics } from '@physics';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  MotionImpulsesComponent,
  MotionSourceComponent,
  realMotionForce,
} from '../../../components/combat/MotionImpulsesComponent';
import { WeaponBladeComponent } from '../../../components/combat/WeaponBladeComponent';
import { AirFlowComponent } from '../../../components/physics/AirFlowComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { World } from '../../../core/ecs/World';
import { MotionImpulseSystem } from '../MotionImpulseSystem';

describe('MotionImpulseSystem', () => {
  let world: World;
  let out: MotionImpulsesComponent;
  let source: MotionSourceComponent;
  let body: Transform3DComponent;
  let weapon: Transform3DComponent;
  const dt = 1 / 60;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new MotionImpulseSystem());
    const scene = world.createEntity('object');
    out = new MotionImpulsesComponent();
    out.enabled = true;
    scene.addComponent(out);
    world.addEntity(scene);
    const host = world.createEntity('object');
    source = new MotionSourceComponent({
      mass: 60,
      volume: 0.065,
      height: 1.65,
      weaponMass: 6,
      force: realMotionForce(),
    });
    body = new Transform3DComponent({ position: [0, 0, 0] });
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

  const total = () =>
    out.records.reduce(
      (sum, record) => sum + (record.shape === 'box' ? Math.hypot(...record.impulse) : 0),
      0,
    );

  it('gives the air nothing while no move is on, or while it is off', () => {
    world.updateRender(dt);
    weapon.setPosition([0.25, 1, 0]);
    world.updateRender(dt);
    expect(out.records).toHaveLength(0);
    source.active.push({ effect: { kind: 'sweep', tier: 'attack', share: 0.6 }, dealt: false });
    out.enabled = false;
    weapon.setPosition([0.5, 1, 0]);
    world.updateRender(dt);
    expect(out.records).toHaveLength(0);
  });

  it('gives what a sweeping blade went through, frame by frame, up to the weapon’s momentum', () => {
    world.updateRender(dt);
    source.active.push({ effect: { kind: 'sweep', tier: 'attack', share: 0.6 }, dealt: false });
    weapon.setPosition([0.25, 1, 0]);
    world.updateRender(dt);
    expect(out.records).toHaveLength(1);
    expect(total()).toBeCloseTo(Physics.Fluid.AIR_DENSITY * 1.2 * 0.15 * 0.25 * 15 * 0.6, 5);
    // A share far above a real blade's: the weapon's 6 kg at 15 m/s bounds what it gives
    out.records.length = 0;
    source.active[0] = { effect: { kind: 'sweep', tier: 'attack', share: 1e4 }, dealt: false };
    for (let i = 2; i < 10; i++) {
      weapon.setPosition([0.25 * i, 1, 0]);
      world.updateRender(dt);
    }
    expect(total()).toBeCloseTo(90, 3);
  });

  it('gives the air a walking body goes through a share of its speed, and none where it was put', () => {
    world.updateRender(dt);
    body.setPosition([0.05, 0, 0]);
    world.updateRender(dt);
    const width = Math.sqrt(0.065 / 1.65);
    expect(total()).toBeCloseTo(Physics.Fluid.AIR_DENSITY * width * 1.65 * 0.05 * 3 * 0.5, 6);
    out.records.length = 0;
    body.setPosition([20, 0, 0]);
    world.updateRender(dt);
    expect(out.records).toHaveLength(0);
  });

  it("gives a walking body's drag against the air it is in: none to air keeping pace with it", () => {
    const scene = world.createEntity('object');
    const flow = new AirFlowComponent();
    // One cell of air moving along x at the walk's speed
    flow.field = {
      unit: 1,
      origin: [-10, -10, -10],
      cellSize: 20,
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
    world.updateRender(dt);
    body.setPosition([0.05, 0, 0]);
    world.updateRender(dt);
    expect(total()).toBeCloseTo(0, 9);
    out.records.length = 0;
    // Walking against it, the body meets the air at twice its speed
    body.setPosition([0, 0, 0]);
    world.updateRender(dt);
    const width = Math.sqrt(0.065 / 1.65);
    expect(total()).toBeCloseTo(0.5 * Physics.Fluid.AIR_DENSITY * width * 1.65 * 36 * dt, 6);
  });

  it('meets the air with its thickness when it cuts edge first', () => {
    world.updateRender(dt);
    source.active.push({ effect: { kind: 'sweep', tier: 'attack', share: 0.6 }, dealt: false });
    // Along y: across the blade in its flat side, so its 1 cm edge goes first
    weapon.setPosition([0, 1.25, 0]);
    world.updateRender(dt);
    expect(total()).toBeCloseTo(Physics.Fluid.AIR_DENSITY * 1.2 * 0.01 * 0.25 * 15 * 0.6, 6);
  });

  it("scales the strikes by the character's force, never the walk", () => {
    source.force = { ...realMotionForce(), strike: 2 };
    world.updateRender(dt);
    source.active.push({ effect: { kind: 'sweep', tier: 'attack', share: 0.6 }, dealt: false });
    weapon.setPosition([0.25, 1, 0]);
    world.updateRender(dt);
    expect(total()).toBeCloseTo(2 * Physics.Fluid.AIR_DENSITY * 1.2 * 0.15 * 0.25 * 15 * 0.6, 5);
    out.records.length = 0;
    source.active.length = 0;
    body.setPosition([0.05, 0, 0]);
    world.updateRender(dt);
    const width = Math.sqrt(0.065 / 1.65);
    expect(total()).toBeCloseTo(Physics.Fluid.AIR_DENSITY * width * 1.65 * 0.05 * 3 * 0.5, 6);
  });

  it('gives a skill’s strike its tier’s power on top', () => {
    source.force = { ...realMotionForce(), strike: 2, power: { attack: 1, skill: 3, ultimate: 5 } };
    world.updateRender(dt);
    source.active.push({ effect: { kind: 'sweep', tier: 'skill', share: 0.6 }, dealt: false });
    weapon.setPosition([0.25, 1, 0]);
    world.updateRender(dt);
    expect(total()).toBeCloseTo(6 * Physics.Fluid.AIR_DENSITY * 1.2 * 0.15 * 0.25 * 15 * 0.6, 5);
  });

  it('sends an impact’s energy out around the caster, once, times its force', () => {
    source.force = { ...realMotionForce(), impact: 2, power: { attack: 1, skill: 1, ultimate: 4 } };
    world.updateRender(dt);
    source.active.push({
      effect: { kind: 'blast', tier: 'ultimate', energy: 100, radius: 2, center: 'caster' },
      dealt: false,
    });
    world.updateRender(dt);
    world.updateRender(dt);
    const rings = out.records.filter((record) => record.shape === 'ring');
    expect(rings).toHaveLength(1);
    const air = Physics.Fluid.AIR_DENSITY * (2 / 3) * Math.PI * 8;
    expect(rings[0].shape === 'ring' && rings[0].impulse).toBeCloseTo(Math.sqrt(2 * 800 * air), 3);
  });

  it('gives a landing the speed the character came down at', () => {
    body.setPosition([0, 2, 0]);
    world.updateRender(dt);
    body.setPosition([0, 2 - 8 * dt, 0]);
    world.updateRender(dt);
    source.active.push({
      effect: { kind: 'slam', tier: 'attack', share: 0.1, radius: 2 },
      dealt: false,
    });
    world.updateRender(dt);
    world.updateRender(dt);
    const rings = out.records.filter((record) => record.shape === 'ring');
    expect(rings).toHaveLength(1);
    const air = Physics.Fluid.AIR_DENSITY * (2 / 3) * Math.PI * 8;
    expect(rings[0].shape === 'ring' && rings[0].impulse).toBeCloseTo(
      Math.sqrt(2 * 0.1 * 0.5 * 66 * 64 * air),
      3,
    );
  });
});
