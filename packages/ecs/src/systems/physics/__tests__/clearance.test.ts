import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../../../types/types';
import { Clearance } from '../props/simulation/Clearance';

describe('Clearance', () => {
  // A ball of radius 1 about the origin
  const ball = (x: number, y: number, z: number) => Math.max(0, Math.hypot(x, y, z) - 1);

  it('never says a place is clearer than it is, and says so where nothing is near', () => {
    const clearance = new Clearance(ball);
    let seed = 7;
    const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let n = 0; n < 5000; n++) {
      const point: Vec3 = [8 * next() - 4, 8 * next() - 4, 8 * next() - 4];
      expect(clearance.at(point)).toBeLessThanOrEqual(ball(point[0], point[1], point[2]));
    }
    expect(clearance.at([4, 0, 0])).toBeGreaterThan(2.5);
  });

  it('measures a place once, until the statics change', () => {
    let asked = 0;
    const clearance = new Clearance(() => {
      asked++;
      return 5;
    });
    clearance.at([0.01, 0.01, 0.01]);
    clearance.at([0.02, 0.02, 0.02]);
    expect(asked).toBe(1);
    clearance.renew();
    clearance.at([0.01, 0.01, 0.01]);
    expect(asked).toBe(2);
  });
});
