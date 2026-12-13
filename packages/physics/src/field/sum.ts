import type { Point, Vec3 } from '../vec';
import { bounds as boundsOf, contains, type Shape } from '../volume/shape';
import { accelerationAt, fade, type Law, potentialOf } from './law';

/** A field laid in space: `law` within `region`, a radial one sourced at `at`. */
export interface Source {
  region: Shape;
  law: Law;
  at: Vec3;
  // 1/s the motion of what it reaches dies away at where the law has its full strength, less
  // as the law fades
  damping: number;
}

/**
 * The field of a space: every source laid in it at once. What a mass feels at a point is a
 * property of the point alone, the sum of the sources that reach it, whatever the mass is.
 */
export interface Sum {
  readonly sources: readonly Source[];
  // Each source's region's bounds, to rule it out of a point without asking its shape
  readonly bounds: readonly (readonly [Vec3, Vec3])[];
}

export function sum(sources: readonly Source[]): Sum {
  return { sources, bounds: sources.map((source) => boundsOf(source.region)) };
}

/** Whether source `index` of `field` reaches `p`. */
export function reaches(field: Sum, index: number, p: Point): boolean {
  const [low, high] = field.bounds[index];
  return (
    p[0] >= low[0] &&
    p[0] <= high[0] &&
    p[1] >= low[1] &&
    p[1] <= high[1] &&
    p[2] >= low[2] &&
    p[2] <= high[2] &&
    contains(field.sources[index].region, p)
  );
}

const one = [0, 0, 0];

/**
 * The acceleration `field` gives at `p`, into `out` at `offset`: the sum of the sources that
 * reach it, none where none does. Gravity is not part of it. Returns the rate, 1/s, motion
 * there dies away at (the sources' dampings add up, each as faded as its law is there).
 */
export function sample(
  out: { [index: number]: number },
  offset: number,
  field: Sum,
  p: Point,
): number {
  let x = 0;
  let y = 0;
  let z = 0;
  let damping = 0;
  const { sources } = field;
  for (let i = 0; i < sources.length; i++) {
    if (!reaches(field, i, p)) continue;
    const source = sources[i];
    accelerationAt(one, 0, source.law, source.at, p);
    x += one[0];
    y += one[1];
    z += one[2];
    damping += source.damping * fade(source.law, source.at, p);
  }
  out[offset] = x;
  out[offset + 1] = y;
  out[offset + 2] = z;
  return damping;
}

/**
 * The potential at `p`, per unit mass, of the sources that reach it and of `gravity` (down -y):
 * what a mass there is accelerated down the slope of. A source's ends at the edge of its region,
 * so it compares points the same sources reach.
 */
export function potential(field: Sum, p: Point, gravity: number): number {
  let total = gravity * p[1];
  const { sources } = field;
  for (let i = 0; i < sources.length; i++) {
    if (reaches(field, i, p)) total += potentialOf(sources[i].law, sources[i].at, p);
  }
  return total;
}
