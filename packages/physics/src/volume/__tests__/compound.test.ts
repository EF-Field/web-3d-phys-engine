import { describe, expect, it } from 'vitest';
import { bounds, type Compound, contains, inflate, measure, rescale, thinnest } from '../compound';

// A quarter turn about +y: the compound's +z faces +x
const QUARTER: [number, number, number, number] = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
const IDENTITY: [number, number, number, number] = [0, 0, 0, 1];

describe('a compound of placed solids', () => {
  const ahead: Compound = {
    kind: 'compound',
    at: [10, 0, 0],
    rotation: QUARTER,
    parts: [{ at: [0, 1, 2], rotation: IDENTITY, solid: { kind: 'box', size: [1, 2, 2] } }],
  };

  it('holds what lies in a solid where its frame puts it', () => {
    // 2 m ahead of a frame facing +x is 2 m along +x
    expect(contains(ahead, [12, 1, 0])).toBe(true);
    expect(contains(ahead, [12.9, 1, 0])).toBe(true);
    expect(contains(ahead, [12, 1, 0.6])).toBe(false);
    expect(contains(ahead, [10, 1, 2])).toBe(false);
  });

  it('lies in the box its turned corners span', () => {
    const [low, high] = bounds(ahead);
    expect(low.map((v) => +v.toFixed(6))).toEqual([11, 0, -0.5]);
    expect(high.map((v) => +v.toFixed(6))).toEqual([13, 2, 0.5]);
  });

  it('holds a sector of a cylinder between its radii, within its angle about its forward', () => {
    const fan: Compound = {
      kind: 'compound',
      at: [0, 0, 0],
      rotation: IDENTITY,
      parts: [
        {
          at: [0, 0, 0],
          rotation: IDENTITY,
          solid: { kind: 'sector', radius: 3, inner: 1, height: 2, angle: Math.PI / 2 },
        },
      ],
    };
    expect(contains(fan, [0, 1, 2])).toBe(true);
    expect(contains(fan, [0, 1, 0.5])).toBe(false);
    expect(contains(fan, [2, 1, 0.5])).toBe(false);
    expect(contains(fan, [0, 2.5, 2])).toBe(false);
    expect(contains(inflate(fan, 0.6), [0, 2.5, 2])).toBe(true);
    expect(contains(inflate(fan, 0.6), [0, 1, 0.5])).toBe(true);
    expect(measure(fan)).toBeCloseTo((Math.PI / 4) * (9 - 1) * 2, 9);
    expect(thinnest(fan)).toBe(2);
  });

  it('moves into another frame with its parts, scaled', () => {
    const metres = rescale(ahead, [10, 0, 0], 2);
    expect(contains(metres, [1, 0.5, 0])).toBe(true);
    expect(contains(metres, [1, 0.5, 0.3])).toBe(false);
  });
});
