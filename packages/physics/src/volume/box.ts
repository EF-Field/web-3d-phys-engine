import type { Point, Vec3 } from '../vec';

/** An axis-aligned box: `size` across, about `center`. */
export interface Box {
  kind: 'box';
  center: Vec3;
  size: Vec3;
}

export function contains({ center: c, size: s }: Box, p: Point): boolean {
  return (
    Math.abs(p[0] - c[0]) <= s[0] / 2 &&
    Math.abs(p[1] - c[1]) <= s[1] / 2 &&
    Math.abs(p[2] - c[2]) <= s[2] / 2
  );
}

export function bounds({ center: c, size: s }: Box): [Vec3, Vec3] {
  return [
    [c[0] - s[0] / 2, c[1] - s[1] / 2, c[2] - s[2] / 2],
    [c[0] + s[0] / 2, c[1] + s[1] / 2, c[2] + s[2] / 2],
  ];
}

export function measure({ size: s }: Box): number {
  return s[0] * s[1] * s[2];
}

export function thinnest({ size: s }: Box): number {
  return Math.min(s[0], s[1], s[2]);
}

/** How much of the box lies within the axis-aligned cell from `low` to `high`, exactly. */
export function overlap({ center: c, size: s }: Box, low: Point, high: Point): number {
  let volume = 1;
  for (let k = 0; k < 3; k++) {
    const span = Math.min(high[k], c[k] + s[k] / 2) - Math.max(low[k], c[k] - s[k] / 2);
    if (!(span > 0)) return 0;
    volume *= span;
  }
  return volume;
}
