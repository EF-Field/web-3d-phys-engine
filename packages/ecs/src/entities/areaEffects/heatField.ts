import { Physics } from '@physics';
import { LifecycleComponent } from '../../components/core/LifecycleComponent';
import {
  HeatFieldComponent,
  type HeatFieldProps,
} from '../../components/physics/HeatFieldComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import type { Entity } from '../../core/ecs/Entity';
import type { World } from '../../core/ecs/World';

export interface HeatFieldEntityProps extends HeatFieldProps {
  // World units: where the heat is laid, its region about it
  at: Physics.Vec3;
  // Seconds it lasts
  seconds: number;
}

/**
 * Heat (HeatFieldComponent) laid at `at` for `seconds`, an area effect of its own:
 * LifecycleSystem removes it when its time is up, whatever laid it.
 */
export function createHeatFieldEntity(world: World, props: HeatFieldEntityProps): Entity {
  const { seconds } = props;
  if (!(seconds > 0) || !Number.isFinite(seconds)) {
    throw new Error(`heat field: ${seconds} s is not a lifetime`);
  }
  const entity = world.createEntity('areaEffect');
  entity.setLabel('heatField');
  entity.addComponent(
    world.createComponent(Transform3DComponent, {
      position: [...props.at],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    }),
  );
  entity.addComponent(world.createComponent(HeatFieldComponent, props));
  entity.addComponent(world.createComponent(LifecycleComponent, seconds * 1000));
  world.addEntity(entity);
  return entity;
}

/** Whether a heat field entity still acts: its time is not up. */
export function heatFieldActs(entity: Entity): boolean {
  return !entity.getComponent<LifecycleComponent>(LifecycleComponent.componentName).isExpired();
}

/** The region a heat field entity fills where it is, world units. */
export function heatFieldRegion(entity: Entity): Physics.Volume.Shape {
  const field = entity.getComponent<HeatFieldComponent>(HeatFieldComponent.componentName);
  const { position } = entity.getComponent<Transform3DComponent>(
    Transform3DComponent.componentName,
  );
  return Physics.Volume.translate(field.region, [position[0], position[1], position[2]]);
}
