import { vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { Physics } from '../../index';

const { Puff } = Physics.Fluid;
const { AIR_DENSITY } = Physics.const;
const STILL: [number, number, number] = [0, 0, 0];

// Steps a puff through still air until it is as slow as `end`, in steps of `dt`
function fly(radius: number, speed: number, end: number, dt: number) {
  const velocity = vec3.fromValues(speed, 0, 0);
  const moved = vec3.create();
  let r = radius;
  let distance = 0;
  let seconds = 0;
  while (vec3.length(velocity) > end) {
    r = Puff.step(velocity, moved, r, STILL, dt).radius;
    distance += moved[0];
    seconds += dt;
  }
  return { distance, seconds, radius: r };
}

describe('a line puff', () => {
  it('reaches as far and as long as its closed form says', () => {
    const closed = Puff.reach(0.26, 12, 1);
    const stepped = fly(0.26, 12, 1, 1e-4);
    expect(stepped.distance).toBeCloseTo(closed.distance, 1);
    expect(stepped.seconds).toBeCloseTo(closed.seconds, 1);
    expect(stepped.radius).toBeCloseTo(0.26 * Math.sqrt(12), 2);
  });

  it('keeps its closed form whatever the frame rate', () => {
    const fine = fly(0.26, 12, 1, 1e-4);
    const coarse = fly(0.26, 12, 1, 1 / 30);
    expect(Math.abs(coarse.distance - fine.distance) / fine.distance).toBeLessThan(0.05);
  });

  it('slows as (r₀ / r)²', () => {
    const velocity = vec3.fromValues(10, 0, 0);
    const moved = vec3.create();
    let r = 0.2;
    for (let i = 0; i < 1000; i++) r = Puff.step(velocity, moved, r, STILL, 1e-4).radius;
    expect(velocity[0]).toBeCloseTo(10 * (0.2 / r) ** 2, 2);
  });

  it('reaches farther the more energy it carries, as its square root', () => {
    const speed = 12;
    const length = 2;
    const reachOf = (energy: number) => {
      const momentum = (2 * energy) / speed;
      return Puff.reach(Puff.radiusOf(momentum, speed, length, AIR_DENSITY), speed, 1).distance;
    };
    expect(reachOf(4 * 36) / reachOf(36)).toBeCloseTo(2, 9);
  });

  it('carries the momentum its radius was found for', () => {
    const r = Puff.radiusOf(6, 12, 2, AIR_DENSITY);
    expect(Puff.mass(AIR_DENSITY, r, 2) * 12).toBeCloseTo(6, 9);
  });

  it('is a ball of air when it would be wider than long', () => {
    const r = Puff.radiusOf(6, 12, 0.01, AIR_DENSITY);
    expect(Puff.mass(AIR_DENSITY, r, 2 * r) * 12).toBeCloseTo(6, 9);
    expect(Puff.radiusOf(6, 12, 0, AIR_DENSITY)).toBeCloseTo(r, 12);
  });

  it('is carried by the air it moves in and slows only through it', () => {
    const velocity = vec3.fromValues(3, 0, 0);
    const moved = vec3.create();
    Puff.step(velocity, moved, 0.3, [3, 0, 0], 0.1);
    expect(velocity[0]).toBeCloseTo(3, 9);
    expect(moved[0]).toBeCloseTo(0.3, 6);
  });

  it('turns back off a surface, losing the energy of what it does not return', () => {
    const velocity = vec3.fromValues(4, -3, 0);
    const lost = Puff.rebound(velocity, [0, 1, 0], 2, 0.5);
    expect(velocity[0]).toBeCloseTo(4, 9);
    expect(velocity[1]).toBeCloseTo(1.5, 9);
    expect(lost).toBeCloseTo(0.5 * 2 * 9 * 0.75, 9);
    expect(Puff.rebound(velocity, [0, 1, 0], 2, 0.5)).toBe(0);
  });
});
