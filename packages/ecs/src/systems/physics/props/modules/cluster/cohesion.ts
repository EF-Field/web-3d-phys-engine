import { Physics } from '@physics';
import type { Vec3 } from '../../../../../types/types';
import type { PropCluster } from './PropCluster';

/** What holds a cluster together. */
export interface Cohesion {
  /** How hard its members are drawn in at its surface, world units a second². */
  pull(cluster: PropCluster, gravity: number): number;
  /**
   * What energy brings every member of a cluster of `mass` out of it, in the units of mass times
   * world units a second, squared: a blow of more breaks it up.
   */
  binding(cluster: PropCluster, mass: number, gravity: number): number;
}

const one = new Float32Array(3);
const sum = new Float32Array(3);

/**
 * Held by the force fields that gathered it: their pull at its surface, gravity's when none does.
 * Bringing a ball drawn evenly out to its surface against that takes m·a·R / 5.
 */
export const FIELD_COHESION: Cohesion = {
  pull({ position: p, radius, pulls }, gravity) {
    if (pulls.length === 0) return gravity;
    const at: Vec3 = [p[0], p[1] + radius, p[2]];
    sum.fill(0);
    for (const { law, at: source } of pulls) {
      Physics.Field.accelerationAt(one, 0, law, source, at);
      for (let k = 0; k < 3; k++) sum[k] += one[k];
    }
    return Math.max(gravity, Math.hypot(sum[0], sum[1], sum[2]));
  },

  binding(cluster, mass, gravity) {
    return (mass * this.pull(cluster, gravity) * cluster.radius) / 5;
  },
};
