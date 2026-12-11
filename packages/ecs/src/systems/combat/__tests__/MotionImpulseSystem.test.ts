import { beforeEach, describe, expect, it } from 'vitest';
import {
  MotionImpulsesComponent,
  MotionSourceComponent,
} from '../../../components/combat/MotionImpulsesComponent';
import { WeaponBladeComponent } from '../../../components/combat/WeaponBladeComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { World } from '../../../core/ecs/World';
import { MotionImpulseSystem } from '../MotionImpulseSystem';
import { AIR_DENSITY } from '../motionImpulse';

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
    source = new MotionSourceComponent({ mass: 60, volume: 0.065, height: 1.65, weaponMass: 6 });
    body = new Transform3DComponent({ position: [0, 0, 0] });
    host.addComponent(source);
    host.addComponent(body);
    world.addEntity(host);
    const held = world.createEntity('object');
    weapon = new Transform3DComponent({ position: [0, 1, 0] });
    held.addComponent(weapon);
    held.addComponent(
      new WeaponBladeComponent({ host: host.id, from: [0, 0, 0], to: [0, 0, 1.2], radius: 0.075 }),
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
    source.active.push({ effect: { kind: 'sweep', share: 0.6 }, dealt: false });
    out.enabled = false;
    weapon.setPosition([0.5, 1, 0]);
    world.updateRender(dt);
    expect(out.records).toHaveLength(0);
  });

  it('gives what a sweeping blade went through, frame by frame, up to the weapon’s momentum', () => {
    world.updateRender(dt);
    source.active.push({ effect: { kind: 'sweep', share: 0.6 }, dealt: false });
    weapon.setPosition([0.25, 1, 0]);
    world.updateRender(dt);
    expect(out.records).toHaveLength(1);
    expect(total()).toBeCloseTo(AIR_DENSITY * 1.2 * 0.15 * 0.25 * 15 * 0.6, 5);
    // A share far above a real blade's: the weapon's 6 kg at 15 m/s bounds what it gives
    out.records.length = 0;
    source.active[0] = { effect: { kind: 'sweep', share: 1e4 }, dealt: false };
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
    expect(total()).toBeCloseTo(AIR_DENSITY * width * 1.65 * 0.05 * 3 * 0.5, 6);
    out.records.length = 0;
    body.setPosition([20, 0, 0]);
    world.updateRender(dt);
    expect(out.records).toHaveLength(0);
  });

  it('gives a landing the speed the character came down at', () => {
    body.setPosition([0, 2, 0]);
    world.updateRender(dt);
    body.setPosition([0, 2 - 8 * dt, 0]);
    world.updateRender(dt);
    source.active.push({ effect: { kind: 'slam', share: 0.1, radius: 2 }, dealt: false });
    world.updateRender(dt);
    world.updateRender(dt);
    const rings = out.records.filter((record) => record.shape === 'ring');
    expect(rings).toHaveLength(1);
    const air = AIR_DENSITY * (2 / 3) * Math.PI * 8;
    expect(rings[0].shape === 'ring' && rings[0].impulse).toBeCloseTo(
      Math.sqrt(2 * 0.1 * 0.5 * 66 * 64 * air),
      3,
    );
  });
});
