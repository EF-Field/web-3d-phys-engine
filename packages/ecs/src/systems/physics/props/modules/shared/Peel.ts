import { vec3 } from 'gl-matrix';
import type { Vec3 } from '../../../../../types/types';
import { type Eddies, peel } from '../../../propAir';
import { WAKE_TURBULENCE } from '../../facts/facts';
import type { PropStep } from '../PropModule';

// How much of a lying leaf's face the air takes hold of, across a heap's leaves (how each lies:
// curled, an edge up, half under its neighbours), spread evenly between these, fixed per leaf.
// Litter's leaves differ: one wind lifts some and not others, and a heap thins out softly
const EXPOSURE_LEAST = 0.6;
const EXPOSURE_MOST = 1.6;

/**
 * What the air peels off props lying with others (propAir.peel: its lift on a plate lying flat
 * against the plate's weight, the law a plate with a body of its own feels on the ground).
 */
export class Peel {
  // World units a second: slower air peels nothing
  least = 0;
  // The air where `windAt` last asked, world units a second
  readonly air = vec3.create();
  private readonly metres = vec3.create();
  private readonly swirl = vec3.create();
  private eddies!: Eddies;
  private step!: PropStep;

  /** Takes a step in: whether its air may peel anything of the field at all. */
  begin(step: PropStep): boolean {
    const { field, models, facts } = step;
    // A probe: the best-exposed leaf in a gust at the eddies' full size
    const gusty = 1 + Math.sqrt(3) * WAKE_TURBULENCE;
    this.least = (field.leastLift * field.unit) / (Math.sqrt(EXPOSURE_MOST) * gusty);
    if (!models.mayReach(this.least)) return false;
    this.step = step;
    this.eddies = facts.eddies(field.unit);
    return true;
  }

  /** The air at `position`, m/s. */
  windAt(position: Vec3 | vec3): vec3 {
    const { models, field } = this.step;
    models.at(position).air.velocity(this.air, position, WAKE_TURBULENCE, this.eddies, this.swirl);
    return vec3.scale(this.metres, this.air, 1 / field.unit);
  }

  /**
   * How a prop lying at `position` leaves in the air there: after how many seconds, never for one
   * that is no plate, and how fast up, m/s.
   */
  of(
    index: number,
    position: Vec3 | vec3,
    exposure = exposureOf(index),
  ): { time: number; speed: number } {
    const { models, field } = this.step;
    const kind = field.made[index];
    if (kind.air !== 'plate') return { time: Infinity, speed: 0 };
    return peel(
      kind,
      field.props[index].scale,
      this.windAt(position),
      field.modules!.rows.layerOf(index) / field.unit,
      models.at(position).air.density(position),
      exposure,
    );
  }

  /**
   * How many props leave from the top over the step, each peeled in `timeOf(k)` seconds (k from
   * the top, undefined past the last prop): as many as their times fill, the last by its chance
   * of fitting. A time that does not fit in what is left, or that is no number at all, ends it.
   */
  count(timeOf: (k: number) => number | undefined): number {
    let left = this.step.dt;
    for (let k = 0; ; k++) {
      const time = timeOf(k);
      if (time === undefined) return k;
      if (!(time <= left)) return k + (this.step.random.next() < left / time ? 1 : 0);
      left -= time;
    }
  }
}

// A leaf's exposure (EXPOSURE_LEAST..EXPOSURE_MOST), fixed by its index: an integer hash to [0, 1)
function exposureOf(index: number): number {
  let h = Math.imul(index ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return EXPOSURE_LEAST + ((h >>> 0) / 4294967296) * (EXPOSURE_MOST - EXPOSURE_LEAST);
}
