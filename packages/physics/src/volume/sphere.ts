import type { Point, Vec3 } from '../vec';

export interface Sphere {
  kind: 'sphere';
  center: Vec3;
  radius: number;
}

export function contains({ center: c, radius }: Sphere, p: Point): boolean {
  return (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2 <= radius * radius;
}

export function bounds({ center: c, radius: r }: Sphere): [Vec3, Vec3] {
  return [
    [c[0] - r, c[1] - r, c[2] - r],
    [c[0] + r, c[1] + r, c[2] + r],
  ];
}

export function measure({ radius }: Sphere): number {
  return (4 / 3) * Math.PI * radius ** 3;
}

export function thinnest({ radius }: Sphere): number {
  return 2 * radius;
}
