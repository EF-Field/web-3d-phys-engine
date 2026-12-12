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
  forceFieldCore,
  forceFieldShape,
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

  it('deals a kick and a pull once, where the cast is', () => {
    out.unit = 2;
    body.setPosition([4, 0, -2]);
    const area = { center: 'caster' as const, radius: 3, height: 2, above: 1 };
    cast({ kind: 'pull', area, speed: 6 }, 0.4);
    cast({ kind: 'kick', area, velocity: [0, -12, 0] }, 0.1);
    world.updateRender(dt);
    body.setPosition([10, 0, -2]);
    world.updateRender(dt);
    const shape = { kind: 'cylinder', base: [4, 2, -2], radius: 6, height: 4 };
    expect(out.dealt).toEqual([
      { kind: 'pull', shape, speed: 6, seconds: 0.4, serial: 1 },
      { kind: 'kick', shape, velocity: [0, -12, 0], spread: 0, ballistic: false, serial: 2 },
    ]);
    expect(fields()).toHaveLength(0);
  });

  it('lays a field of its own, which acts after its delay for its seconds whatever the cast does', () => {
    body.setPosition([4, 0, -2]);
    const area = { center: 'caster' as const, radius: 3, height: 2, above: 0 };
    cast(
      {
        kind: 'field',
        area,
        acceleration: [0, 9.81, 0],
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
    expect(forceFieldShape(entity)).toEqual({
      kind: 'cylinder',
      base: [4, 0, -2],
      radius: 3,
      height: 2,
    });
    const field = entity.getComponent<ForceFieldComponent>(ForceFieldComponent.componentName);
    expect(field.damping).toBe(4);
    expect(field.acceleration).toEqual([0, 9.81, 0]);
    // It waits out its delay, then acts
    expect(field.delay).toBe(0.2);
    expect(forceFieldActs(entity)).toBe(false);
    // The cast ends and the caster moves on: the field stays where it was laid
    casts.active.length = 0;
    body.setPosition([10, 0, -2]);
    world.updateLogic(0.3);
    world.updateRender(dt);
    expect(fields()).toHaveLength(1);
    expect(forceFieldShape(fields()[0]).base).toEqual([4, 0, -2]);
    expect(forceFieldActs(entity)).toBe(true);
    // Its time up (its delay and its seconds), LifecycleSystem takes it away
    world.updateLogic(0.3);
    expect(fields()).toHaveLength(1);
    world.updateLogic(0.2);
    world.updateLogic(dt);
    expect(fields()).toHaveLength(0);
  });

  it('lays a field’s core over its cast center, and stops acting when its time is up', () => {
    out.unit = 2;
    body.setPosition([4, 0, -2]);
    const area = { center: 'caster' as const, radius: 3, height: 3, above: 0.5 };
    cast(
      {
        kind: 'field',
        area,
        acceleration: [0, 0, 0],
        rate: 2,
        attraction: { above: 1.5, acceleration: 40 },
      },
      0.5,
    );
    world.updateRender(dt);
    const [entity] = fields();
    const field = entity.getComponent<ForceFieldComponent>(ForceFieldComponent.componentName);
    expect(field.attraction).toBe(40);
    expect(forceFieldShape(entity).base).toEqual([4, 1, -2]);
    expect(forceFieldCore(entity)).toEqual([4, 3, -2]);
    expect(forceFieldActs(entity)).toBe(true);
    world.updateLogic(0.5);
    expect(forceFieldActs(entity)).toBe(false);
  });

  it('refuses a field with no lifetime of its own', () => {
    const field = {
      base: [0, 0, 0] as [number, number, number],
      radius: 3,
      height: 2,
      acceleration: [0, 15, 0] as [number, number, number],
      damping: 0,
    };
    expect(() => createForceFieldEntity(world, { ...field, seconds: Infinity })).toThrow(
      /not a lifetime/,
    );
  });
});
