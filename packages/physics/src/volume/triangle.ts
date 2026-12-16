import type { Point } from '../vec';

/** Writes into `out` the point of the triangle `a`, `b`, `c` nearest `p`. A sliver counts as its edges. */
export function closestOnTriangle(
  out: { [k: number]: number },
  p: Point,
  a: Point,
  b: Point,
  c: Point,
): void {
  // Where p lies against each corner and edge (Ericson, Real-Time Collision Detection, 5.1.5)
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const along = (edge: number[], from: Point) =>
    edge[0] * (p[0] - from[0]) + edge[1] * (p[1] - from[1]) + edge[2] * (p[2] - from[2]);
  const at = (v: number, w: number) => {
    for (let k = 0; k < 3; k++) out[k] = a[k] + ab[k] * v + ac[k] * w;
  };
  const d1 = along(ab, a);
  const d2 = along(ac, a);
  if (d1 <= 0 && d2 <= 0) return at(0, 0);
  const d3 = along(ab, b);
  const d4 = along(ac, b);
  if (d3 >= 0 && d4 <= d3) return at(1, 0);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return at(d1 / (d1 - d3), 0);
  const d5 = along(ab, c);
  const d6 = along(ac, c);
  if (d6 >= 0 && d5 <= d6) return at(0, 1);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return at(0, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return at(1 - w, w);
  }
  const sum = va + vb + vc;
  at(vb / sum, vc / sum);
}
