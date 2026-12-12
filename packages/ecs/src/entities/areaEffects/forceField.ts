import { Physics } from '@physics';
import { LifecycleComponent } from '../../components/core/LifecycleComponent';
import {
  ForceFieldComponent,
  type ForceFieldProps,
} from '../../components/physics/ForceFieldComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import type { Entity } from '../../core/ecs/Entity';
import type { World } from '../../core/ecs/World';

export interface ForceFieldEntityProps extends ForceFieldProps {
  // World units: where the field is laid, its region about it and a radial law's source
  at: Physics.Vec3;
  // Seconds it lasts; without, it lasts until it is removed
  seconds?: number;
}

/**
 * A force field (ForceFieldComponent) laid at `at` for `seconds`, an area effect of its own:
 * LifecycleSystem removes it when its time is up, whatever laid it. One laid without `seconds`
 * has no lifetime: it acts from the start, its delay unused, until it is removed.
 */
export function createForceFieldEntity(world: World, props: ForceFieldEntityProps): Entity {
  const { seconds } = props;
  if (seconds !== undefined && (!(seconds > 0) || !Number.isFinite(seconds))) {
    throw new Error(`force field: ${props.seconds} s is not a lifetime`);
  }
  const entity = world.createEntity('areaEffect');
  entity.setLabel('forceField');
  entity.addComponent(
    world.createComponent(Transform3DComponent, {
      position: [...props.at],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    }),
  );
  entity.addComponent(world.createComponent(ForceFieldComponent, props));
  if (seconds !== undefined) {
    entity.addComponent(world.createComponent(LifecycleComponent, seconds * 1000));
  }
  world.addEntity(entity);
  return entity;
}

/** Whether a force field entity acts: its delay is over and its time not up. */
export function forceFieldActs(entity: Entity): boolean {
  const field = entity.getComponent<ForceFieldComponent>(ForceFieldComponent.componentName);
  const life = entity.tryGetComponent(LifecycleComponent);
  return !life || (life.elapsed >= field.delay && !life.isExpired());
}

/** Where a force field entity is: its radial law's source, world units. */
export function forceFieldSource(entity: Entity): Physics.Vec3 {
  const { position } = entity.getComponent<Transform3DComponent>(
    Transform3DComponent.componentName,
  );
  return [position[0], position[1], position[2]];
}

/** The region a force field entity fills where it is, world units. */
export function forceFieldRegion(entity: Entity): Physics.Volume.Shape {
  const field = entity.getComponent<ForceFieldComponent>(ForceFieldComponent.componentName);
  return Physics.Volume.translate(field.region, forceFieldSource(entity));
}
