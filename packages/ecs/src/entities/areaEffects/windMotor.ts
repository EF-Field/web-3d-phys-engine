import type { Physics } from '@physics';
import { LifecycleComponent } from '../../components/core/LifecycleComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import {
  WindMotorComponent,
  type WindMotorProps,
} from '../../components/physics/WindMotorComponent';
import type { Entity } from '../../core/ecs/Entity';
import type { World } from '../../core/ecs/World';

export interface WindMotorEntityProps extends WindMotorProps {
  // World units
  at: Physics.Vec3;
  // Seconds it runs; without, until it is removed
  seconds?: number;
}

/** A wind (WindMotorComponent) running at `at`, an area effect of its own. */
export function createWindMotorEntity(world: World, props: WindMotorEntityProps): Entity {
  const entity = world.createEntity('areaEffect');
  entity.setLabel('windMotor');
  entity.addComponent(
    world.createComponent(Transform3DComponent, {
      position: [...props.at],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    }),
  );
  entity.addComponent(world.createComponent(WindMotorComponent, props));
  if (props.seconds !== undefined) {
    entity.addComponent(world.createComponent(LifecycleComponent, props.seconds * 1000));
  }
  world.addEntity(entity);
  return entity;
}
