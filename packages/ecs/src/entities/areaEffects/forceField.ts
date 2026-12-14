import { Physics } from '@physics';
import { LifecycleComponent } from '../../components/core/LifecycleComponent';
import {
  ForceFieldComponent,
  type ForceFieldProps,
} from '../../components/physics/ForceFieldComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import type { Entity } from '../../core/ecs/Entity';
import type { World } from '../../core/ecs/World';

// LifecycleComponent's endless lifetime
const ENDLESS = -1;

export interface ForceFieldEntityProps extends ForceFieldProps {
  // World units: where the field is laid, its region about it and a radial law's source
  at: Physics.Vec3;
  // Seconds it lasts; without, it lasts until it is removed
  seconds?: number;
}

/**
 * A force field (ForceFieldComponent) laid at `at` for `seconds`, an area effect of its own:
 * LifecycleSystem removes it when its time is up, whatever laid it. One laid without `seconds`
 * lasts until it is removed; its age is kept all the same (an endless LifecycleComponent), which
 * its delay and its pulses count from.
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
  entity.addComponent(
    world.createComponent(LifecycleComponent, seconds === undefined ? ENDLESS : seconds * 1000),
  );
  world.addEntity(entity);
  return entity;
}

/** Whether a force field entity acts: its delay is over, its time not up, and it is in a pulse. */
export function forceFieldActs(entity: Entity): boolean {
  const field = entity.getComponent<ForceFieldComponent>(ForceFieldComponent.componentName);
  const life = entity.getComponent<LifecycleComponent>(LifecycleComponent.componentName);
  const age = life.elapsed - field.delay;
  if (age < 0 || life.isExpired()) return false;
  const { pulse } = field;
  return !pulse || age % pulse.period < pulse.on;
}

/** Where a force field entity is: its radial law's source, world units. */
export function forceFieldSource(entity: Entity): Physics.Vec3 {
  const { position } = entity.getComponent<Transform3DComponent>(
    Transform3DComponent.componentName,
  );
  return [position[0], position[1], position[2]];
}

/**
 * Where a force field entity stills the air, world units of `unit` to the metre: its region, and
 * of a law that falls off the ball in which it still beats gravity, as beyond it its damping
 * has faded with its pull.
 */
export function forceFieldStill(entity: Entity, unit: number): Physics.Volume.Shape {
  const { law } = entity.getComponent<ForceFieldComponent>(ForceFieldComponent.componentName);
  const reach = Physics.Field.reach(law, Physics.const.GRAVITY);
  if (!Number.isFinite(reach)) return forceFieldRegion(entity);
  return { kind: 'sphere', center: forceFieldSource(entity), radius: reach * unit };
}

/** The region a force field entity fills where it is, world units. */
export function forceFieldRegion(entity: Entity): Physics.Volume.Shape {
  const field = entity.getComponent<ForceFieldComponent>(ForceFieldComponent.componentName);
  return Physics.Volume.translate(field.region, forceFieldSource(entity));
}
