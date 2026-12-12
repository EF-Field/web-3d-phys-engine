import { beforeEach, describe, expect, it } from 'vitest';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { SelectionMarkerComponent } from '../../../components/rendering/SelectionMarkerComponent';
import type { Entity } from '../../../core/ecs/Entity';
import { World } from '../../../core/ecs/World';
import { boundsShown, showBounds } from '../../../entities/selection';
import { SELECTION_MARKERS } from '../SelectionMarkerSystem';

describe('bounds outlines', () => {
  let world: World;
  let a: Entity;
  let b: Entity;

  beforeEach(() => {
    Reflect.set(World, 'instance', undefined);
    world = new World();
    a = world.createEntity('object');
    a.addComponent(new Transform3DComponent({ position: [0, 0, 0] }));
    world.addEntity(a);
    b = world.createEntity('object');
    b.addComponent(new Transform3DComponent({ position: [1, 0, 0] }));
    world.addEntity(b);
  });

  const markers = () => world.getEntitiesWithComponents([SelectionMarkerComponent]);

  it('runs its system only while anything is outlined', () => {
    expect(world.hasSystems(SELECTION_MARKERS)).toBe(false);
    showBounds(world, a, true);
    showBounds(world, b, true);
    expect(world.hasSystems(SELECTION_MARKERS)).toBe(true);
    expect(boundsShown(world, a)).toBe(true);
    showBounds(world, a, false);
    world.updateRender(1 / 60);
    expect(world.hasSystems(SELECTION_MARKERS)).toBe(true);
    world.removeEntity(b);
    world.updateRender(1 / 60);
    expect(markers()).toHaveLength(0);
    expect(world.hasSystems(SELECTION_MARKERS)).toBe(false);
    showBounds(world, a, true);
    expect(world.hasSystems(SELECTION_MARKERS)).toBe(true);
    expect(markers()).toHaveLength(1);
  });
});
