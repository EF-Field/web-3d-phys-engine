import { describe, expect, it } from 'vitest';
import { lensFocus } from '../lensFocus';

describe('lensFocus', () => {
  it('gives the blur as a share of the picture, whatever the world’s unit', () => {
    // 50 mm at f/2 on a 24 mm high sensor, focused at 2.05 m: a 0.625 mm circle
    const fov = (2 * Math.atan(12 / 50) * 180) / Math.PI;
    const focus = { distance: 2.05, aperture: 2, focalLength: 50 };
    expect(lensFocus(focus, fov, 1)?.blur).toBeCloseTo(0.625 / 24, 6);
    expect(lensFocus(focus, fov, 10)?.blur).toBeCloseTo(0.625 / 24, 6);
    expect(lensFocus(focus, fov, 10)?.distance).toBeCloseTo(20.5, 6);
  });

  it('carries a range over in world units, its radius a share already', () => {
    expect(lensFocus({ far: { start: 5, end: 20, radius: 0.005 } }, 30, 10)).toEqual({
      far: { start: 50, end: 200, radius: 0.005 },
    });
    expect(lensFocus({ near: { start: 4, end: 12, radius: 0.005 } }, 30, 10)).toEqual({
      near: { start: 40, end: 120, radius: 0.005 },
    });
  });

  it('is nothing for a shot that sets none', () => {
    expect(lensFocus(undefined, 30, 1)).toBeUndefined();
  });
});
