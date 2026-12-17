import type { Physics } from '@physics';
import type { Vec3 } from '../../../../../types/types';

/** How a prop that is a solid box meets a surface. */
export const SOLID_CONTACT: Physics.Contact.BoxContact = {
  restitution: 0.2,
  soft: 0.5,
  friction: 0.6,
};

/** How far the faces of the box at `slot` of `halves` lie from its middle on the mean. */
export function meanHalf(halves: ArrayLike<number>, slot: number): number {
  const a = 3 * slot;
  return Math.cbrt(halves[a] * halves[a + 1] * halves[a + 2]);
}

/** The upright box about some props: what acts outside it reaches none of them. */
export class Extent {
  readonly low: [number, number, number] = [Infinity, Infinity, Infinity];
  readonly high: [number, number, number] = [-Infinity, -Infinity, -Infinity];

  clear(): void {
    this.low.fill(Infinity);
    this.high.fill(-Infinity);
  }

  /** Takes in the point at `at` of `position`. */
  add(position: ArrayLike<number>, at: number): void {
    const { low, high } = this;
    for (let k = 0; k < 3; k++) {
      const p = position[at + k];
      if (p < low[k]) low[k] = p;
      if (p > high[k]) high[k] = p;
    }
  }

  meets(low: ArrayLike<number>, high: ArrayLike<number>): boolean {
    for (let k = 0; k < 3; k++) if (this.low[k] > high[k] || this.high[k] < low[k]) return false;
    return true;
  }

  meetsAbout(center: Vec3, reach: number): boolean {
    for (let k = 0; k < 3; k++) {
      if (this.low[k] > center[k] + reach || this.high[k] < center[k] - reach) return false;
    }
    return true;
  }
}

/** A character's capsule as solid props meet it: an upright cylinder about its axis. */
export interface Walker {
  center: Vec3;
  // How high over and under its center it reaches
  most: number;
  radius: number;
  // World units a second, across
  vx: number;
  vz: number;
}

/**
 * How fast a walker closes on a prop at `at` of `position` that moves at (`vx`, `vz`) and reaches
 * `reach` from its middle, along `normal` (x, z; set here), from the walker to it; 0 for one it
 * does not touch, or that gets away from it.
 */
export function closing(
  { center, most, radius, vx: wx, vz: wz }: Walker,
  position: ArrayLike<number>,
  at: number,
  reach: number,
  vx: number,
  vz: number,
  normal: [number, number],
): number {
  if (Math.abs(position[at + 1] - center[1]) > most) return 0;
  const dx = position[at] - center[0];
  const dz = position[at + 2] - center[2];
  const distance = Math.hypot(dx, dz);
  if (distance >= radius + reach || distance === 0) return 0;
  normal[0] = dx / distance;
  normal[1] = dz / distance;
  const speed = (wx - vx) * normal[0] + (wz - vz) * normal[1];
  return speed > 0 ? speed : 0;
}
