import type { Flight } from '../../../components/physics/PropPile';
import { flyThroughAir } from '@physics/fluid/drag';

/**
 * A pile's flight through air moving at `air` (m/s, in a world of metres) at a leaf's drag rate
 * (its broadside fall about 1 m/s).
 */
export function flightIn(air: [number, number, number]): Flight {
  return (_, position, velocity, dt) => flyThroughAir(position, velocity, air, 9, 9.81, dt);
}

/** Through still air. */
export const STILL_AIR = flightIn([0, 0, 0]);
