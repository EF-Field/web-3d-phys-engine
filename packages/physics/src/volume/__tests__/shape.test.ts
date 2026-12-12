import { describe, expect, it } from 'vitest';
import { Physics } from '../../index';

const { Volume } = Physics;

describe('a shape', () => {
  const shapes: Physics.Volume.Shape[] = [
    { kind: 'sphere', center: [1, 2, 3], radius: 0.5 },
    { kind: 'cylinder', base: [1, 2, 3], radius: 0.5, height: 2 },
    { kind: 'capsule', from: [1, 2, 3], to: [2, 2, 3], radius: 0.25 },
    { kind: 'box', center: [1, 2, 3], size: [1, 2, 0.5] },
  ];

  it.each(shapes)('holds its own volume ($kind), by a fine sampling of its bounds', (shape) => {
    const [low, high] = Volume.bounds(shape);
    const n = 60;
    const step = [0, 1, 2].map((k) => (high[k] - low[k]) / n);
    let hits = 0;
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++)
        for (let k = 0; k < n; k++) {
          const p = [
            low[0] + (i + 0.5) * step[0],
            low[1] + (j + 0.5) * step[1],
            low[2] + (k + 0.5) * step[2],
          ];
          if (Volume.contains(shape, p)) hits++;
        }
    const sampled = hits * step[0] * step[1] * step[2];
    expect(sampled / Volume.measure(shape)).toBeCloseTo(1, 1);
  });

  it.each(shapes)('keeps its place and size in another unit ($kind)', (shape) => {
    const metres = Volume.rescale(shape, [1, 0, 0], 2);
    expect(Volume.measure(metres)).toBeCloseTo(Volume.measure(shape) / 8, 12);
    const [low] = Volume.bounds(shape);
    const [lowMetres] = Volume.bounds(metres);
    expect(lowMetres).toEqual([(low[0] - 1) / 2, low[1] / 2, low[2] / 2]);
  });
});
