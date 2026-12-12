import { describe, expect, it } from 'vitest';
import { accelerationAt, converges, type Law, scaled } from '../law';

const at = (
  law: Law,
  p: [number, number, number],
  source: [number, number, number] = [0, 0, 0],
) => {
  const out = [0, 0, 0];
  accelerationAt(out, 0, law, source, p);
  return out;
};

describe('field laws', () => {
  it('gives a uniform law’s acceleration everywhere', () => {
    const law: Law = { kind: 'uniform', acceleration: [0, 9.81, 0] };
    expect(at(law, [3, -2, 7])).toEqual([0, 9.81, 0]);
  });

  it('draws toward an attractor’s source at its full strength beyond its core', () => {
    const law: Law = { kind: 'radial', strength: -40, core: 1 };
    const a = at(law, [3, 5, 4], [3, 1, 1]);
    expect(Math.hypot(...a)).toBeCloseTo(40);
    expect(a[1] / a[2]).toBeCloseTo(4 / 3);
    expect(a[1]).toBeLessThan(0);
  });

  it('grows from nothing at the source to its strength at its core, continuously', () => {
    const law: Law = { kind: 'radial', strength: -40, core: 2 };
    expect(at(law, [0, 0, 0])).toEqual([0, 0, 0]);
    expect(at(law, [0, 0.5, 0])[1]).toBeCloseTo(-10);
    expect(at(law, [0, 2 - 1e-9, 0])[1]).toBeCloseTo(at(law, [0, 2 + 1e-9, 0])[1]);
  });

  it('pushes outward with a positive strength, falling off as the inverse square if asked', () => {
    const law: Law = { kind: 'radial', strength: 8, core: 1, falloff: 'inverseSquare' };
    expect(at(law, [2, 0, 0])[0]).toBeCloseTo(2);
    expect(at(law, [4, 0, 0])[0]).toBeCloseTo(0.5);
  });

  it('converges only when it draws inward', () => {
    expect(converges({ kind: 'radial', strength: -1, core: 0 })).toBe(true);
    expect(converges({ kind: 'radial', strength: 1, core: 0 })).toBe(false);
    expect(converges({ kind: 'uniform', acceleration: [0, -1, 0] })).toBe(false);
  });

  it('scales its accelerations and lengths into smaller units', () => {
    expect(scaled({ kind: 'uniform', acceleration: [0, 2, 1] }, 4)).toEqual({
      kind: 'uniform',
      acceleration: [0, 8, 4],
    });
    expect(scaled({ kind: 'radial', strength: -3, core: 0.5 }, 4)).toEqual({
      kind: 'radial',
      strength: -12,
      core: 2,
    });
  });
});
