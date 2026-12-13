import { beforeEach, describe, expect, it } from 'vitest';
import { SpatialGridComponent } from '../../../components/physics/SpatialGridComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import type { Entity } from '../../../core/ecs/Entity';
import { World } from '../../../core/ecs/World';
import { SpatialGridSystem } from '../SpatialGridSystem';

describe('SpatialGridSystem', () => {
  let world: World;
  let grids: SpatialGridComponent;

  const place = (x: number, y: number, z: number): Transform3DComponent => {
    const entity = world.createEntity('object');
    const transform = new Transform3DComponent({ position: [x, y, z] });
    entity.addComponent(transform);
    world.addEntity(entity);
    return transform;
  };
  const near = (x: number, y: number, z: number, r: number): Entity[] => {
    const found: Entity[] = [];
    grids.near('bodies', x, y, z, r, (entity) => found.push(entity));
    return found;
  };

  beforeEach(async () => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new SpatialGridSystem());
    await world.initSystems();
    grids = world
      .getEntitiesWithComponents([SpatialGridComponent])[0]
      .getComponent<SpatialGridComponent>(SpatialGridComponent.componentName);
    grids.track('bodies', { cellSize: 1, with: [Transform3DComponent] });
  });

  it('lays the tracked entities out once a step, where they are that step', () => {
    const a = place(0.5, 0.5, 0.5);
    place(10, 0, 0);
    world.updateLogic(1 / 60);
    expect(near(0, 0, 0, 1).map((e) => e.tryGetComponent(Transform3DComponent))).toEqual([a]);
    const grid = grids.grid('bodies');
    expect(grids.grid('bodies')).toBe(grid);
    expect(grids.members('bodies')).toHaveLength(2);
    a.setPosition([10.2, 0, 0]);
    // Not until the next step
    expect(near(10, 0, 0, 0.5)).toHaveLength(1);
    world.updateLogic(1 / 60);
    expect(near(10, 0, 0, 0.5)).toHaveLength(2);
    expect(near(0, 0, 0, 1)).toHaveLength(0);
  });
});
