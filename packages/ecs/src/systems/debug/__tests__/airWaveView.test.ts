import { describe, expect, it } from 'vitest';
import { tubeMesh } from '../AirWaveViewSystem';

describe('an air wave tube', () => {
  it('is laid on its line with unit normals out from it, round at both ends', () => {
    const arc = [-1, 0, 0, -0.5, 0, 0.4, 0, 0, 0.5, 0.5, 0, 0.4, 0.5, 0, 0.4, 1, 0, 0];
    const { vertices, indices } = tubeMesh(arc);
    expect(vertices.length).toBeGreaterThan(0);
    expect(indices.length % 3).toBe(0);
    for (const index of indices) expect(index).toBeLessThan(vertices.length);
    const radius = 0.2;
    // Inflated, every vertex lies `radius` from the line's nearest point
    for (const { position, normal } of vertices) {
      expect(Math.hypot(...normal!)).toBeCloseTo(1, 6);
      const p = Array.from(position, (value, k) => value + normal![k] * radius);
      let nearest = Infinity;
      for (let i = 3; i < arc.length; i += 3) {
        const a = arc.slice(i - 3, i);
        const b = arc.slice(i, i + 3);
        const ab = b.map((value, k) => value - a[k]);
        const length = ab.reduce((sum, value) => sum + value * value, 0);
        const t =
          length > 0
            ? Math.min(
                1,
                Math.max(0, ab.reduce((sum, value, k) => sum + value * (p[k] - a[k]), 0) / length),
              )
            : 0;
        nearest = Math.min(nearest, Math.hypot(...p.map((value, k) => value - a[k] - t * ab[k])));
      }
      expect(nearest).toBeGreaterThan(radius * 0.7);
      expect(nearest).toBeLessThan(radius * 1.0001);
    }
  });

  it('has nothing to draw without a length', () => {
    expect(tubeMesh([0, 0, 0, 0, 0, 0]).indices).toEqual([]);
  });
});
