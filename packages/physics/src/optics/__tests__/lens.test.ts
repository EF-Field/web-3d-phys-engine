import { describe, expect, it } from 'vitest';
import { circleAtInfinity, circleShare, sensorHeight } from '../lens';

describe('a thin lens', () => {
  it('images infinity as f²/(N(S − f))', () => {
    // 50 mm at f/2 focused at 2.05 m: 2.5e-3 / (2 · 2)
    expect(circleAtInfinity(0.05, 2, 2.05)).toBeCloseTo(0.000625, 9);
    expect(circleAtInfinity(0.05, 2, 0.05)).toBe(Infinity);
  });

  it('agrees with the lens equation at a finite depth', () => {
    const [f, n, s, d] = [0.085, 1.8, 2, 3.5];
    const image = (z: number) => (f * z) / (z - f);
    // The cone of light meeting at the point's image, cut by the sensor at the focus' image
    const exact = ((f / n) * Math.abs(image(s) - image(d))) / image(d);
    expect(circleAtInfinity(f, n, s) * circleShare(s, d)).toBeCloseTo(exact, 9);
  });

  it('is sharp at the focus and opens the other way in front of it', () => {
    expect(circleShare(2, 2)).toBe(0);
    expect(circleShare(2, 1)).toBe(-1);
  });

  it('a 24 mm high sensor sees 27° through 50 mm', () => {
    expect(sensorHeight(0.05, 2 * Math.atan(0.012 / 0.05))).toBeCloseTo(0.024, 9);
  });
});
