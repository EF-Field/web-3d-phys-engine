import { Physics } from '@physics';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  type CastEffect,
  CastEffectsComponent,
} from '../../../components/combat/CastEffectsComponent';
import { ForceFieldComponent } from '../../../components/physics/ForceFieldComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { WorldActionsComponent } from '../../../components/physics/WorldActionsComponent';
import { World } from '../../../core/ecs/World';
import {
  createForceFieldEntity,
  forceFieldActs,
  forceFieldRegion,
  forceFieldSource,
} from '../../../entities/areaEffects/forceField';
import { LifecycleSystem } from '../../core/LifecycleSystem';
import { ForceFieldSystem } from '../ForceFieldSystem';

describe('ForceFieldSystem', () => {
  let world: World;
  let out: WorldActionsComponent;
  let casts: CastEffectsComponent;
  let body: Transform3DComponent;
  const dt = 1 / 60;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new ForceFieldSystem());
    world.addSystem(new LifecycleSystem());
    const scene = world.createEntity('object');
    out = new WorldActionsComponent();
    scene.addComponent(out);
    world.addEntity(scene);
    const host = world.createEntity('object');
    casts = new CastEffectsComponent();
    body = new Transform3DComponent({ position: [0, 0, 0] });
    host.addComponent(casts);
    host.addComponent(body);
    world.addEntity(host);
  });

  const cast = (effect: CastEffect, seconds: number) => {
    const move = { effect, seconds, dealt: false };
    casts.active.push(move);
    return move;
  };
  const fields = () => world.getEntitiesWithComponents([ForceFieldComponent]);

  it('deals a kick once, where the cast is', () => {
    out.unit = 2;
    body.setPosition([4, 0, -2]);
    const area = { center: 'caster' as const, radius: 3, height: 2, above: 1 };
    cast({ kind: 'kick', area, velocity: [0, -12, 0] }, 0.1);
    world.updateRender(dt);
    body.setPosition([10, 0, -2]);
    world.updateRender(dt);
    const shape = { kind: 'cylinder', base: [4, 2, -2], radius: 6, height: 4 };
    expect(out.dealt).toEqual([
      { kind: 'kick', shape, velocity: [0, -12, 0], spread: 0, ballistic: false, serial: 1 },
    ]);
    expect(fields()).toHaveLength(0);
  });

  it('kicks within a move’s hit volumes, placed on the caster and turned as it faces', () => {
    out.unit = 2;
    body.setPosition([4, 0, -2]);
    // A quarter turn about +y: the caster faces +x
    body.setRotationQuat([0, Math.SQRT1_2, 0, Math.SQRT1_2]);
    const shapes = [
      {
        known: true,
        offset: [0, 1, 2] as [number, number, number],
        rotation: [0, 0, 0, 1] as [number, number, number, number],
        shape: 'box' as const,
        size: [1, 2, 2] as [number, number, number],
      },
    ];
    cast({ kind: 'kick', area: { center: 'caster', shapes }, velocity: [0, 6, 0] }, 0.1);
    world.updateRender(dt);
    expect(out.dealt).toHaveLength(1);
    const [kick] = out.dealt;
    if (kick.kind !== 'kick') throw new Error('not a kick');
    expect(kick.shape.kind).toBe('compound');
    // 2 m ahead of the caster at 2 units a metre, along +x
    expect(Physics.Volume.contains(kick.shape, [8, 2, -2])).toBe(true);
    expect(Physics.Volume.contains(kick.shape, [8, 2, 0])).toBe(false);
    expect(Physics.Volume.contains(kick.shape, [4, 2, 2])).toBe(false);
  });

  it('lays a field of its own, which acts after its delay for its seconds whatever the cast does', () => {
    body.setPosition([4, 0, -2]);
    const area = { center: 'caster' as const, radius: 3, height: 2, above: 0 };
    cast(
      {
        kind: 'field',
        area,
        law: { kind: 'uniform', acceleration: [0, 9.81, 0] },
        rate: 4,
        delay: 0.2,
      },
      0.5,
    );
    world.updateRender(dt);
    world.updateRender(dt);
    expect(fields()).toHaveLength(1);
    const [entity] = fields();
    expect(entity.isType('areaEffect')).toBe(true);
    expect(forceFieldRegion(entity)).toEqual({
      kind: 'cylinder',
      base: [4, 0, -2],
      radius: 3,
      height: 2,
    });
    const field = entity.getComponent<ForceFieldComponent>(ForceFieldComponent.componentName);
    expect(field.damping).toBe(4);
    expect(field.law).toEqual({ kind: 'uniform', acceleration: [0, 9.81, 0] });
    // It waits out its delay, then acts
    expect(field.delay).toBe(0.2);
    expect(forceFieldActs(entity)).toBe(false);
    // The cast ends and the caster moves on: the field stays where it was laid
    casts.active.length = 0;
    body.setPosition([10, 0, -2]);
    world.updateLogic(0.3);
    world.updateRender(dt);
    expect(fields()).toHaveLength(1);
    expect(forceFieldSource(fields()[0])).toEqual([4, 0, -2]);
    expect(forceFieldActs(entity)).toBe(true);
    // Its time up (its delay and its seconds), LifecycleSystem takes it away
    world.updateLogic(0.3);
    expect(fields()).toHaveLength(1);
    world.updateLogic(0.2);
    world.updateLogic(dt);
    expect(fields()).toHaveLength(0);
  });

  it('lays a field at its height over its cast center, its area where the cast put it, and stops acting when its time is up', () => {
    out.unit = 2;
    body.setPosition([4, 0, -2]);
    const area = { center: 'caster' as const, radius: 3, height: 3, above: 0.5 };
    cast(
      {
        kind: 'field',
        area,
        at: 1.5,
        law: { kind: 'radial', strength: -40, core: 0.5 },
        rate: 2,
      },
      0.5,
    );
    world.updateRender(dt);
    const [entity] = fields();
    const field = entity.getComponent<ForceFieldComponent>(ForceFieldComponent.componentName);
    expect(field.law).toEqual({ kind: 'radial', strength: -40, core: 0.5 });
    expect(forceFieldSource(entity)).toEqual([4, 3, -2]);
    expect(forceFieldRegion(entity)).toEqual({
      kind: 'cylinder',
      base: [4, 1, -2],
      radius: 6,
      height: 6,
    });
    expect(forceFieldActs(entity)).toBe(true);
    world.updateLogic(0.5);
    expect(forceFieldActs(entity)).toBe(false);
  });

  it('refuses a field with no lifetime of its own', () => {
    const field = {
      at: [0, 0, 0] as [number, number, number],
      region: { kind: 'sphere' as const, center: [0, 0, 0] as [number, number, number], radius: 3 },
      law: { kind: 'uniform' as const, acceleration: [0, 15, 0] as [number, number, number] },
      damping: 0,
    };
    expect(() => createForceFieldEntity(world, { ...field, seconds: Infinity })).toThrow(
      /not a lifetime/,
    );
  });

  it('keeps a field laid without seconds acting until it is removed', () => {
    const entity = createForceFieldEntity(world, {
      at: [0, 2, 0],
      region: { kind: 'sphere', center: [0, 0, 0], radius: 3 },
      law: { kind: 'radial', strength: -40, core: 0.25 },
      damping: 2,
    });
    for (let i = 0; i < 600; i++) world.updateLogic(dt);
    expect(fields()).toEqual([entity]);
    expect(forceFieldActs(entity)).toBe(true);
    world.removeEntity(entity);
    expect(fields()).toHaveLength(0);
  });

  it('acts only in its pulses: the first `on` seconds of every period', () => {
    const entity = createForceFieldEntity(world, {
      at: [0, 2, 0],
      region: { kind: 'sphere', center: [0, 0, 0], radius: 3 },
      law: { kind: 'radial', strength: -40, core: 0.25 },
      damping: 2,
      pulse: { period: 1, on: 0.4 },
    });
    const acting: boolean[] = [];
    for (let i = 0; i < 150; i++) {
      world.updateLogic(dt);
      if (i % 15 === 7) acting.push(forceFieldActs(entity));
    }
    // Sampled every quarter second from 0.13 s on
    expect(acting).toEqual([true, true, false, false, true, true, false, false, true, true]);
  });
});
