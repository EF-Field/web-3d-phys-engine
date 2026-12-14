import { beforeEach, describe, expect, it } from 'vitest';
import { SkillCastComponent } from '../../../components/combat/SkillCastComponent';
import {
  TimeDilationComponent,
  type TimeDilationWindow,
} from '../../../components/combat/TimeDilationComponent';
import { VisibilityParentComponent } from '../../../components/rendering/VisibilityParentComponent';
import type { Entity } from '../../../core/ecs/Entity';
import { World } from '../../../core/ecs/World';
import { entityTimeScale, TimeDilationSystem } from '../TimeDilationSystem';

const window = (over: Partial<TimeDilationWindow>): TimeDilationWindow => ({
  start: 0.5,
  end: 1,
  duration: 0.2,
  curve: () => 0.25,
  layer: 'self',
  sparesCaster: false,
  finishesWithAction: false,
  ...over,
});

describe('TimeDilationSystem', () => {
  let world: World;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new TimeDilationSystem());
  });

  function caster(windows: TimeDilationWindow[]): { entity: Entity; cast: SkillCastComponent } {
    const entity = world.createEntity('object');
    const cast = world.createComponent(SkillCastComponent, {}) as SkillCastComponent;
    entity.addComponent(cast);
    entity.addComponent(
      world.createComponent(TimeDilationComponent, { bySkill: new Map([['ult', windows]]) }),
    );
    world.addEntity(entity);
    return { entity, cast };
  }

  // Moves the cast to `elapsed` and runs a frame of `step` seconds
  const frame = async (cast: SkillCastComponent, elapsed: number, step = 0.05) => {
    cast.elapsed = elapsed;
    await world.updateRender(step);
  };

  it("slows the caster from the window's start for its duration of undilated time", async () => {
    const { entity, cast } = caster([window({})]);
    cast.begin('ult', 0.4);
    await frame(cast, 0.4);
    expect(entityTimeScale(world, entity)).toBe(1);
    await frame(cast, 0.52);
    expect(entityTimeScale(world, entity)).toBe(0.25);
    // Still on while the cast's own clock barely moves
    await frame(cast, 0.53, 0.1);
    expect(entityTimeScale(world, entity)).toBe(0.25);
    await frame(cast, 0.54, 0.1);
    expect(entityTimeScale(world, entity)).toBe(1);
  });

  it('evaluates the curve at the elapsed fraction of the duration', async () => {
    const { entity, cast } = caster([window({ curve: (t) => t, duration: 1 })]);
    cast.begin('ult', 0.5);
    await frame(cast, 0.5, 0.1);
    await frame(cast, 0.6, 0.25);
    expect(entityTimeScale(world, entity)).toBeCloseTo(0.25);
  });

  it('ends a dilation that finishes with its action when the cast leaves the window', async () => {
    const { entity, cast } = caster([window({ duration: 10, finishesWithAction: true })]);
    cast.begin('ult', 0.5);
    await frame(cast, 0.5);
    expect(entityTimeScale(world, entity)).toBe(0.25);
    cast.end('interrupted');
    await world.updateRender(0.05);
    expect(entityTimeScale(world, entity)).toBe(1);
  });

  it('slows every host under a global one but the caster it spares, and what is drawn with them', async () => {
    const { entity, cast } = caster([window({ layer: 'global', sparesCaster: true })]);
    const other = caster([]).entity;
    const effect = world.createEntity('effect');
    effect.addComponent(world.createComponent(VisibilityParentComponent, { parent: other.id }));
    world.addEntity(effect);
    cast.begin('ult', 0.5);
    await frame(cast, 0.5);
    expect(entityTimeScale(world, entity)).toBe(1);
    expect(entityTimeScale(world, other)).toBe(0.25);
    expect(entityTimeScale(world, effect)).toBe(0.25);
  });

  it('starts nothing the cast jumped over', async () => {
    const { entity, cast } = caster([window({})]);
    cast.begin('ult', 0.2);
    await frame(cast, 0.2);
    cast.jump(0.8);
    await world.updateRender(0.05);
    expect(entityTimeScale(world, entity)).toBe(1);
  });
});
