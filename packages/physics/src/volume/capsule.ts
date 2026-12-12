import type { Point, Vec3 } from '../vec';

/** Every point within `radius` of the segment from `from` to `to`. */
export interface Capsule {
  kind: 'capsule';
  from: Vec3;
  to: Vec3;
  radius: number;
}

export function contains({ from: a, to: b, radius }: Capsule, p: Point): boolean {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const abz = b[2] - a[2];
  const length = abx * abx + aby * aby + abz * abz;
  const apx = p[0] - a[0];
  const apy = p[1] - a[1];
  const apz = p[2] - a[2];
  const t = length > 0 ? Math.min(1, Math.max(0, (apx * abx + apy * aby + apz * abz) / length)) : 0;
  return (apx - t * abx) ** 2 + (apy - t * aby) ** 2 + (apz - t * abz) ** 2 <= radius * radius;
}

export function bounds({ from: a, to: b, radius: r }: Capsule): [Vec3, Vec3] {
  return [
    [Math.min(a[0], b[0]) - r, Math.min(a[1], b[1]) - r, Math.min(a[2], b[2]) - r],
    [Math.max(a[0], b[0]) + r, Math.max(a[1], b[1]) + r, Math.max(a[2], b[2]) + r],
  ];
}

export function measure({ from: a, to: b, radius }: Capsule): number {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  return Math.PI * radius * radius * (length + (4 / 3) * radius);
}

export function thinnest({ radius }: Capsule): number {
  return 2 * radius;
}
