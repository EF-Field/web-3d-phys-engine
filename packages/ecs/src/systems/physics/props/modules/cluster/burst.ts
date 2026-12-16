import { vec3 } from 'gl-matrix';
import type { Vec3 } from '../../../../../types/types';
import type { PropSweep } from '../../facts/facts';
import { REPOSE } from '../Heap';

// How far to the side a load on packed grains reaches for each unit of depth it is passed on:
// the slope of the wedge that gives way under it, 45° less half the grains' angle of friction,
// which is the angle a heap of them stands at (REPOSE)
const SPREAD = Math.tan(Math.PI / 4 - Math.atan(REPOSE) / 2);

/** A cluster as a blow finds it. */
export interface Struck {
  center: vec3;
  count: number;
  masses: ArrayLike<number>;
  // World units: how far a member reaches from its own center
  reach: number;
  /** Goes through the members, each with where it is and its place `k` among them. */
  visit(each: (position: Vec3, index: number, k: number) => void): void;
  /** What energy breaks it up, at the mass its members add up to (Cohesion.binding). */
  binding(mass: number): number;
}

/** What a blow makes of a cluster: which members leave it, by their place, and how fast. */
export interface Parted {
  leaves(k: number): boolean;
  velocity(out: Float32Array, offset: number, position: Vec3, k: number): void;
}

/** How a cluster gives way under a blade. */
export interface Burst {
  /** Undefined for a blow that drives nothing out: the blade then moves only what it meets. */
  strike(struck: Struck, sweep: PropSweep): Parted | undefined;
}

/**
 * Members lie packed against one another: what the blade meets cannot give way but by driving
 * what lies behind it, so the blow goes on through the ball in a wedge that opens ahead of the
 * blade as wide as packed grains pass a load on (SPREAD). The blade and all it drives go on as
 * one (an inelastic blow: leaves do not bounce), each driven member away from the blade, so they
 * leave as a jet that fans out. That puts the energy of the driven into the ball: where it is more
 * than what holds the ball together, the ball does not hold, and the rest flies apart from the
 * line of the blow with what energy is over. Where it is less, the ball loses the jet and stays.
 * A blow too slow for that either — the driven have less energy than it takes to bring them out —
 * drives nothing out.
 */
export class JetBurst implements Burst {
  // The driven members and the way each goes, by place among the members
  private drove = new Uint8Array(0);
  private ways = new Float32Array(0);
  private readonly target = vec3.create();
  private readonly velocity = vec3.create();
  private readonly along = vec3.create();
  private readonly normal = vec3.create();
  private readonly way = vec3.create();
  private readonly point = vec3.create();

  strike(struck: Struck, sweep: PropSweep): Parted | undefined {
    const { count, masses, reach } = struck;
    if (this.drove.length < count) {
      this.drove = new Uint8Array(2 * count);
      this.ways = new Float32Array(6 * count);
    }
    const { drove, ways, way, normal } = this;
    let drivenMass = 0;
    let mass = 0;
    struck.visit((position, index, k) => {
      const m = masses[index];
      mass += m;
      drove[k] = this.drives(sweep, position, reach) ? 1 : 0;
      if (!drove[k]) return;
      drivenMass += m;
      ways[k * 3] = way[0];
      ways[k * 3 + 1] = way[1];
      ways[k * 3 + 2] = way[2];
    });
    if (!(drivenMass > 0)) return undefined;
    // The blade's speed across itself where it comes nearest the ball's middle
    const speed = this.across(sweep, struck.center);
    const shared = (sweep.mass * speed) / (sweep.mass + drivenMass);
    const energy = 0.5 * drivenMass * shared * shared;
    const binding = struck.binding(mass);
    if (energy * mass <= binding * drivenMass) return undefined;
    const apart = energy > binding ? Math.sqrt((2 * (energy - binding)) / mass) : 0;
    const axis = vec3.scale(vec3.create(), normal, 1 / (speed || 1));
    const from = vec3.clone(this.target);
    return {
      leaves: (k) => apart > 0 || drove[k] === 1,
      velocity: (out, offset, position, k) => {
        if (drove[k]) {
          // Each as fast across the blade as the blade there goes, shared likewise
          for (let n = 0; n < 3; n++) out[offset + n] = ways[k * 3 + n] * shared;
          return;
        }
        vec3.subtract(way, position, from);
        vec3.scaleAndAdd(way, way, axis, -vec3.dot(way, axis));
        if (vec3.length(way) > 0) vec3.normalize(way, way);
        else vec3.copy(way, axis);
        for (let n = 0; n < 3; n++) out[offset + n] = way[n] * apart;
      },
    };
  }

  // The blade's velocity across its length where it comes nearest `position` (what goes along it
  // slides), into `normal`, and that place into `target`: how fast
  private across(sweep: PropSweep, position: Vec3 | vec3): number {
    const { target, velocity, along, normal } = this;
    sweep.bladeAt(vec3.copy(this.point, position), target, velocity, along);
    vec3.scaleAndAdd(normal, velocity, along, -vec3.dot(velocity, along));
    return vec3.length(normal);
  }

  // Whether the blow drives a member at `position`, by how far ahead of the blade it lies the way
  // the blade goes and how far off to the side; its direction from the blade into `way`
  private drives(sweep: PropSweep, position: Vec3, reach: number): boolean {
    const { way, normal } = this;
    const speed = this.across(sweep, position);
    if (!(speed > 0)) return false;
    vec3.scale(normal, normal, 1 / speed);
    vec3.subtract(way, position, this.target);
    const ahead = vec3.dot(way, normal);
    const aside = Math.sqrt(Math.max(0, vec3.squaredLength(way) - ahead * ahead));
    if (ahead < -(sweep.radius + reach)) return false;
    if (aside > sweep.radius + reach + Math.max(0, ahead) * SPREAD) return false;
    // What the blade has in it goes the blade's way
    vec3.scaleAndAdd(way, way, normal, Math.max(0, sweep.radius + reach - ahead));
    vec3.normalize(way, way);
    return true;
  }
}
