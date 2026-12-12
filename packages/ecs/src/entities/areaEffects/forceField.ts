import type { Physics } from '@physics';
import { LifecycleComponent } from '../../components/core/LifecycleComponent';
import {
  ForceFieldComponent,
  type ForceFieldProps,
} from '../../components/physics/ForceFieldComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import type { Entity } from '../../core/ecs/Entity';
import type { World } from '../../core/ecs/World';

export interface ForceFieldEntityProps extends ForceFieldProps {
  // World units: where the field's cylinder stands
  base: Physics.Vec3;
  // Seconds it lasts
  seconds: number;
}

/**
 * A force field (ForceFieldComponent) laid at `base` for `seconds`, an area effect of its own:
 * LifecycleSystem removes it when its time is up, whatever laid it.
 */
export function createForceFieldEntity(world: World, props: ForceFieldEntityProps): Entity {
  if (!(props.seconds > 0) || !Number.isFinite(props.seconds)) {
    throw new Error(`force field: ${props.seconds} s is not a lifetime`);
  }
  const entity = world.createEntity('areaEffect');
  entity.setLabel('forceField');
  entity.addComponent(
    world.createComponent(Transform3DComponent, {
      position: [...props.base],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    }),
  );
  entity.addComponent(world.createComponent(ForceFieldComponent, props));
  entity.addComponent(world.createComponent(LifecycleComponent, props.seconds * 1000));
  world.addEntity(entity);
  return entity;
}

/** Whether a force field entity acts: its delay is over and its time not up. */
export function forceFieldActs(entity: Entity): boolean {
  const field = entity.getComponent<ForceFieldComponent>(ForceFieldComponent.componentName);
  const life = entity.tryGetComponent(LifecycleComponent);
  return !life || (life.elapsed >= field.delay && !life.isExpired());
}

/** The cylinder a force field entity fills, world units. */
export function forceFieldShape(entity: Entity): Physics.Volume.Cylinder {
  const field = entity.getComponent<ForceFieldComponent>(ForceFieldComponent.componentName);
  const { position } = entity.getComponent<Transform3DComponent>(
    Transform3DComponent.componentName,
  );
  return {
    kind: 'cylinder',
    base: [position[0], position[1], position[2]],
    radius: field.radius,
    height: field.height,
  };
}

/** The core a force field entity draws toward (ForceFieldComponent.attraction), world units. */
export function forceFieldCore(entity: Entity): Physics.Vec3 {
  const field = entity.getComponent<ForceFieldComponent>(ForceFieldComponent.componentName);
  const { position } = entity.getComponent<Transform3DComponent>(
    Transform3DComponent.componentName,
  );
  return [position[0], position[1] + field.core, position[2]];
}
