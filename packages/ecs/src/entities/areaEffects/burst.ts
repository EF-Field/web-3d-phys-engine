import type { Physics } from '@physics';
import { BlastComponent, type BlastProps } from '../../components/physics/BlastComponent';
import { ImpulseComponent, type ImpulseProps } from '../../components/physics/ImpulseComponent';
import { ShatterComponent, type ShatterProps } from '../../components/physics/ShatterComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import type { Entity } from '../../core/ecs/Entity';
import type { World } from '../../core/ecs/World';

// World units: where it goes off
interface Placed {
  at: Physics.Vec3;
}

/** A blast (BlastComponent) at `at` on the ground, an entity BurstSystem sets off. */
export function createBlastEntity(world: World, props: BlastProps & Placed): Entity {
  const entity = placedEntity(world, 'blast', props.at);
  entity.addComponent(world.createComponent(BlastComponent, props));
  world.addEntity(entity);
  return entity;
}

/** An impulse (ImpulseComponent) given about `at`, an entity BurstSystem gives. */
export function createImpulseEntity(world: World, props: ImpulseProps & Placed): Entity {
  const entity = placedEntity(world, 'impulse', props.at);
  entity.addComponent(world.createComponent(ImpulseComponent, props));
  world.addEntity(entity);
  return entity;
}

/** What breaks all that can in a region (ShatterComponent) about `at`, an entity BurstSystem gives. */
export function createShatterEntity(world: World, props: ShatterProps & Placed): Entity {
  const entity = placedEntity(world, 'shatter', props.at);
  entity.addComponent(world.createComponent(ShatterComponent, props));
  world.addEntity(entity);
  return entity;
}

function placedEntity(world: World, label: string, at: Physics.Vec3): Entity {
  const entity = world.createEntity('areaEffect');
  entity.setLabel(label);
  entity.addComponent(
    world.createComponent(Transform3DComponent, {
      position: [...at],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    }),
  );
  return entity;
}
