import type { Point, Vec3 } from '../vec';

/** An upright cylinder standing on `base`, `radius` around its axis and `height` tall. */
export interface Cylinder {
  kind: 'cylinder';
  base: Vec3;
  radius: number;
  height: number;
}

export function contains({ base: b, radius, height }: Cylinder, p: Point): boolean {
  return (
    p[1] >= b[1] &&
    p[1] <= b[1] + height &&
    (p[0] - b[0]) ** 2 + (p[2] - b[2]) ** 2 <= radius * radius
  );
}

export function bounds({ base: b, radius: r, height }: Cylinder): [Vec3, Vec3] {
  return [
    [b[0] - r, b[1], b[2] - r],
    [b[0] + r, b[1] + height, b[2] + r],
  ];
}

export function measure({ radius, height }: Cylinder): number {
  return Math.PI * radius * radius * height;
}

export function thinnest({ radius, height }: Cylinder): number {
  return Math.min(2 * radius, height);
}
