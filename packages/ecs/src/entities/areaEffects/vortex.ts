import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { VortexComponent } from '../../components/physics/VortexComponent';
import type { Entity } from '../../core/ecs/Entity';
import type { World } from '../../core/ecs/World';

/**
 * The vortex of a swing of a blade, an entity of its own at `at` (world units), with no loop
 * yet: its sweep sheds them onto it (shedLoop), and VortexSystem removes it once its air has
 * gone still.
 */
export function createVortexEntity(world: World, at: ArrayLike<number>): Entity {
  const entity = world.createEntity('areaEffect');
  entity.setLabel('vortex');
  entity.addComponent(
    world.createComponent(Transform3DComponent, {
      position: [at[0], at[1], at[2]],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    }),
  );
  entity.addComponent(
    world.createComponent<VortexComponent, typeof VortexComponent>(VortexComponent, undefined),
  );
  world.addEntity(entity);
  return entity;
}
