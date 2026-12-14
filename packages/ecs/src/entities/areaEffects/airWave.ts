import { Physics } from '@physics';
import { LifecycleComponent } from '../../components/core/LifecycleComponent';
import {
  AirWaveComponent,
  type AirWaveProps,
  arcLength,
} from '../../components/physics/AirWaveComponent';
import { ColliderComponent } from '../../components/physics/ColliderComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import type { Entity } from '../../core/ecs/Entity';
import type { World } from '../../core/ecs/World';

export interface AirWaveEntityProps extends AirWaveProps {
  // World units: where its arc is measured from
  anchor: Physics.Vec3;
  // World units a metre
  unit: number;
}

/**
 * An air wave (AirWaveComponent) thrown at `anchor`, an entity of its own: its tube holds the air
 * of its radius about its arc and is its collider (a tube sensor, world units, which AirWaveSystem
 * widens with it), and it lasts as long as the line puff law gives it in still air (AirWaveSystem
 * keeps that up to date as it flies); LifecycleSystem removes it then.
 */
export function createAirWaveEntity(world: World, props: AirWaveEntityProps): Entity {
  const length = arcLength(props.arc);
  const speed = Math.hypot(...props.velocity);
  if (!(length > 0) || !(props.radius > 0) || !(speed > props.endSpeed)) {
    throw new Error(`air wave: no tube (${length} m long, ${props.radius} m thick, ${speed} m/s)`);
  }
  const { anchor, unit, ...wave } = props;
  const entity = world.createEntity('areaEffect');
  entity.setLabel('airWave');
  entity.addComponent(
    world.createComponent(Transform3DComponent, {
      position: [...anchor],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    }),
  );
  const mass = Physics.Fluid.Puff.mass(Physics.const.AIR_DENSITY, props.radius, length);
  entity.addComponent(world.createComponent(AirWaveComponent, { ...wave, mass }));
  entity.addComponent(
    world.createComponent(ColliderComponent, {
      shape3D: {
        kind: 'tube',
        points: Array.from(props.arc, (value) => value * unit),
        radius: props.radius * unit,
      },
    }),
  );
  const { seconds } = Physics.Fluid.Puff.reach(props.radius, speed, props.endSpeed);
  entity.addComponent(world.createComponent(LifecycleComponent, seconds * 1000));
  world.addEntity(entity);
  return entity;
}

/**
 * What an air wave is thrown with, from a blade's sweep: the curve the blade's middle went along
 * (`path`, world points relative to `anchor`, metres), the momentum it threw (N·s, the way it
 * flies) at `speed` m/s, turning back off the ground at `restitution`. Its tube is as thick as that momentum's air at that speed about the
 * path; nothing for a sweep that threw nothing.
 */
export function airWaveOf(
  path: ArrayLike<number>,
  momentum: Physics.Vec3,
  speed: number,
  endSpeed: number,
  restitution: number,
): AirWaveProps | undefined {
  const amount = Math.hypot(...momentum);
  const length = arcLength(path);
  if (!(amount > 0) || !(speed > endSpeed) || !(length > 0)) return undefined;
  const radius = Physics.Fluid.Puff.radiusOf(amount, speed, length, Physics.const.AIR_DENSITY);
  const scale = speed / amount;
  return {
    arc: path,
    radius,
    velocity: [momentum[0] * scale, momentum[1] * scale, momentum[2] * scale],
    endSpeed,
    restitution,
  };
}
