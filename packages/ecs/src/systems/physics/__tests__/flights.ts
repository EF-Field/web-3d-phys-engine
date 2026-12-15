import { Physics } from '@physics';
import { vec3 } from 'gl-matrix';
import type { Flight } from '../../../components/physics/PropPile';

/**
 * A pile's flight through air moving at `air` (m/s, in a world of metres) at a leaf's drag rate
 * (its broadside fall about 1 m/s).
 */
export function flightIn(air: [number, number, number]): Flight {
  return (batch, dt) => {
    const position: [number, number, number] = [0, 0, 0];
    const velocity = vec3.create();
    for (let slot = 0; slot < batch.count; slot++) {
      const s = slot * 3;
      for (let k = 0; k < 3; k++) {
        position[k] = batch.position[s + k];
        velocity[k] = batch.velocity[s + k];
      }
      Physics.Fluid.flyThroughAir(position, velocity, air, 9, 9.81, dt);
      batch.position.set(position, s);
      batch.velocity.set(velocity, s);
    }
  };
}

/** Through still air. */
export const STILL_AIR = flightIn([0, 0, 0]);
