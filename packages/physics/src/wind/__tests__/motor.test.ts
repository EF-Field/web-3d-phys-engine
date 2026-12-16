import { describe, expect, it } from 'vitest';
import { Physics } from '@physics';

const ball: Physics.Wind.Motor = {
  kind: 'ball',
  speed: 10,
  ramp: 0.5,
  inward: false,
  radius: 2,
  angle: 2 * Math.PI,
};
const box: Physics.Wind.Motor = {
  kind: 'box',
  speed: 10,
  ramp: 0.1,
  inward: false,
  length: 4,
  width: 2,
  height: 1,
  bothWays: false,
};
const air = (
  motor: Physics.Wind.Motor,
  point: [number, number, number],
  forward: [number, number] = [0, 1],
) => {
  const out = [0, 0, 0];
  const reached = Physics.Wind.addVelocity(out, { at: [0, 0, 0], forward, motor }, point);
  return { out, reached };
};

describe('a wind motor', () => {
  it('blows a ball out along the ground, fading to its rim', () => {
    expect(air(ball, [1, 0.5, 0]).out[0]).toBeCloseTo(7.5);
    expect(air(ball, [1, 0.5, 0]).out[1]).toBe(0);
    expect(air(ball, [-1, 0, 0]).out[0]).toBeCloseTo(-7.5);
    expect(air(ball, [0.25, 0, 0]).out[0]).toBeCloseTo(2.5 * (1 - 1 / 64));
    expect(air(ball, [2.1, 0, 0]).reached).toBe(false);
    expect(air(ball, [0, 1, 0]).reached).toBe(false);
  });

  it('draws in when inward', () => {
    expect(air({ ...ball, inward: true }, [1, 0, 0]).out[0]).toBeCloseTo(-7.5);
  });

  it('keeps a sector to its angle about its forward', () => {
    const half: Physics.Wind.Motor = { ...ball, angle: Math.PI };
    expect(air(half, [0, 0, 1]).reached).toBe(true);
    expect(air(half, [0, 0, -1]).reached).toBe(false);
    expect(air({ ...ball, angle: 1.4 * Math.PI }, [0, 0, -1]).reached).toBe(true);
  });

  it('blows a box along its forward, turned as it is', () => {
    expect(air(box, [0, 0, 2]).out[2]).toBeCloseTo(10);
    expect(air(box, [0, 0, 3]).out[2]).toBeCloseTo(5);
    expect(air(box, [0.75, 0, 2]).out[2]).toBeCloseTo(5);
    expect(air(box, [0, 0, -1]).reached).toBe(false);
    expect(air({ ...box, bothWays: true }, [0, 0, -1]).out[2]).toBeCloseTo(-10);
    expect(air(box, [2, 0, 0], [1, 0]).out).toEqual([10, 0, 0]);
  });

  it('is bounded by all it moves, and scales with the world', () => {
    const placed = { at: [1, 0, 0] as const, forward: [1, 0] as const, motor: box };
    expect(Physics.Wind.bounds(placed)).toEqual([
      [1, -0.5, -1],
      [5, 0.5, 1],
    ]);
    const big = Physics.Wind.scaled(box, 10);
    expect(air(big, [0, 0, 20]).out[2]).toBeCloseTo(100);
  });
});
