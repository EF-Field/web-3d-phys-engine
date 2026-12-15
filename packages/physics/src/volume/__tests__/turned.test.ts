import { describe, expect, it } from 'vitest';
import { Physics } from '../..';

// A quarter turn about +y: +z to +x, +x to −z
const QUARTER: Physics.Volume.Quat = [0, Math.SQRT1_2, 0, Math.SQRT1_2];

describe('a shape turned about the origin', () => {
  const shapes: Physics.Volume.Shape[] = [
    { kind: 'sphere', center: [0, 1, 3], radius: 1 },
    { kind: 'cylinder', base: [0, 0, 3], radius: 1, height: 2 },
    { kind: 'capsule', from: [0, 1, 2], to: [0, 1, 4], radius: 0.55 },
    { kind: 'box', center: [0, 1, 3], size: [1, 2, 3] },
    {
      kind: 'compound',
      at: [0, 1, 3],
      rotation: [0, 0, 0, 1],
      parts: [{ at: [0, 0, 0], rotation: [0, 0, 0, 1], solid: { kind: 'box', size: [1, 2, 3] } }],
    },
  ];
  it.each(shapes)('holds what it held, turned with it: $kind', (shape) => {
    const turned = Physics.Volume.turned(shape, QUARTER);
    for (const x of [-0.9, -0.2, 0.4, 1.2]) {
      for (const y of [0.1, 0.7, 1.6, 2.3]) {
        for (const z of [1.2, 1.8, 2.6, 4.3]) {
          expect(Physics.Volume.contains(turned, [z, y, -x])).toBe(
            Physics.Volume.contains(shape, [x, y, z]),
          );
        }
      }
    }
  });
});
