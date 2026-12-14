import { describe, expect, it } from 'vitest';
import { depth, type Law, reach, speedAt } from '../law';

const ground: Law = { density: 1500, width: 0.25, attenuation: 10 };
const air: Law = { density: 1.2, width: 1, attenuation: Infinity, deepens: 0.5 };

describe('a wave running out from a point', () => {
  it('moves the medium in its pulse with the energy it carries, spread along its ring', () => {
    const u = speedAt(500, 2, ground);
    const ring = 0.5 * 1500 * u * u * 2 * Math.PI * 2 * 0.25 * 0.25;
    expect(ring).toBeCloseTo(500 * Math.exp(-2 / 10), 9);
  });

  it('falls as one over the root of the distance through the ground, one over it through the air', () => {
    const still: Law = { ...ground, attenuation: Infinity };
    expect(speedAt(500, 4, still) / speedAt(500, 1, still)).toBeCloseTo(0.5, 12);
    expect(speedAt(500, 4, ground)).toBeLessThan(speedAt(500, 4, still));
    expect(speedAt(500, 4, air) / speedAt(500, 2, air)).toBeCloseTo(0.5, 12);
    expect(depth(air, 4)).toBe(2);
    expect(depth(ground, 4)).toBe(0.25);
  });

  it('holds its speed at its width within it, and is nothing without energy', () => {
    expect(speedAt(500, 0, ground)).toBe(speedAt(500, 0.25, ground));
    expect(speedAt(0, 1, ground)).toBe(0);
  });

  it('runs as far as its medium still moves faster than still', () => {
    const r = reach(500, 0.3, ground);
    expect(speedAt(500, r, ground)).toBeCloseTo(0.3, 6);
    expect(reach(500, 1e3, ground)).toBe(0);
    expect(reach(4 * 500, 0.3, ground)).toBeGreaterThan(r);
  });
});
