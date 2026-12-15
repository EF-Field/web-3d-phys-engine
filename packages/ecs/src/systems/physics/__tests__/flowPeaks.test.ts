import { describe, expect, it } from 'vitest';
import { type AirFlowSample, FlowPeaks } from '../airFlow';

// A repeatable source of numbers in [0, 1) (mulberry32)
function seeded(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function still(nx: number, ny: number, nz: number) {
  return {
    unit: 2,
    origin: [-3, 1, 5],
    cellSize: 0.25,
    nx,
    ny,
    nz,
    u: new Float64Array((nx + 1) * ny * nz),
    v: new Float64Array(nx * (ny + 1) * nz),
    w: new Float64Array(nx * ny * (nz + 1)),
    density: new Float64Array(nx * ny * nz),
    wind: [0, 0, 0],
    ambientDensity: 1.2,
  } satisfies AirFlowSample;
}

describe('where the flow is fast', () => {
  it('covers no ground while the air is slower everywhere', () => {
    const field = still(8, 4, 6);
    field.u.fill(0.1);
    const peaks = new FlowPeaks();
    peaks.renew(field);
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    peaks.cover(1, box);
    expect(box[0]).toBe(Infinity);
  });

  it('holds every cell the flow reaches the speed in, and not the whole grid', () => {
    const random = seeded(7);
    const speed = 3;
    for (let round = 0; round < 20; round++) {
      const field = still(12, 5, 10);
      const { unit, origin, nx, ny, nz } = field;
      const h = field.cellSize * unit;
      // A few gusts, each a face or two of one component
      for (const faces of [field.u, field.v, field.w]) {
        for (let n = 0; n < 2; n++) faces[Math.floor(random() * faces.length)] = 4 * random();
      }
      const peaks = new FlowPeaks();
      peaks.renew(field);
      const box = [Infinity, Infinity, -Infinity, -Infinity];
      peaks.cover(speed, box);
      for (let k = 0; k < nz; k++) {
        for (let j = 0; j < ny; j++) {
          for (let i = 0; i < nx; i++) {
            const point = [
              origin[0] + (i + 0.5) * h,
              origin[1] + (j + 0.5) * h,
              origin[2] + (k + 0.5) * h,
            ];
            if (peaks.at(point) < speed) continue;
            expect(point[0]).toBeGreaterThanOrEqual(box[0]);
            expect(point[0]).toBeLessThanOrEqual(box[2]);
            expect(point[2]).toBeGreaterThanOrEqual(box[1]);
            expect(point[2]).toBeLessThanOrEqual(box[3]);
          }
        }
      }
    }
    // One gust in a corner leaves the far side out
    const field = still(12, 5, 10);
    field.u[0] = 5;
    const peaks = new FlowPeaks();
    peaks.renew(field);
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    peaks.cover(speed, box);
    expect(box[2]).toBeLessThan(field.origin[0] + 4 * field.cellSize * field.unit);
    expect(box[3]).toBeLessThan(field.origin[2] + 4 * field.cellSize * field.unit);
  });
});
