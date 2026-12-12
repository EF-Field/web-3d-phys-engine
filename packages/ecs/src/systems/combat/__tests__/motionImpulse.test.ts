import { Physics } from '@physics';
import { describe, expect, it } from 'vitest';
import { slamImpulse, sweepImpulse } from '../motionImpulse';

describe('what a move gives the air', () => {
  // A blade 1.2 m long and 0.15 m across, its broad side carried 0.25 m along x in a frame
  const before = [0, 1, 0, 0, 1, 1.2];
  const from = [0.25, 1, 0];
  const to = [0.25, 1, 1.2];

  it('gives the swept air the blade’s speed times its share, along its way', () => {
    const record = sweepImpulse(before, from, to, 0.075, 0.15, 1 / 60, 0.6, Infinity)!;
    const air = Physics.Fluid.AIR_DENSITY * 1.2 * 0.15 * 0.25;
    expect(record.impulse[0]).toBeCloseTo(air * 15 * 0.6, 6);
    expect(record.impulse[1]).toBe(0);
    expect(record.impulse[2]).toBe(0);
    // The box holds both places of the blade
    expect(record.size[0]).toBeCloseTo(0.25 + 0.15, 6);
    expect(record.size[2]).toBeCloseTo(1.2 + 0.15, 6);
    expect(record.center[0]).toBeCloseTo(0.125, 6);
  });

  it('gives no more than the weapon has left to give', () => {
    const record = sweepImpulse(before, from, to, 0.075, 0.15, 1 / 60, 6, 0.1)!;
    expect(Math.hypot(...record.impulse)).toBeCloseTo(0.1, 9);
    expect(sweepImpulse(before, from, to, 0.075, 0.15, 1 / 60, 6, 0)).toBeUndefined();
    expect(sweepImpulse(before, [0, 1, 0], [0, 1, 1.2], 0.075, 0.15, 1 / 60, 1, 1)).toBeUndefined();
  });

  it('turns an impact’s energy into the air’s outward momentum', () => {
    // A tenth of 65 kg coming down at 8 m/s, to the air within 2 m
    const record = slamImpulse([1, 0, 2], 2, 208)!;
    const air = Physics.Fluid.AIR_DENSITY * (2 / 3) * Math.PI * 8;
    const speed = record.impulse / air;
    expect(0.5 * air * speed * speed).toBeCloseTo(208, 6);
    expect(speed).toBeGreaterThan(3);
    expect(speed).toBeLessThan(6);
    expect(slamImpulse([0, 0, 0], 2, 0)).toBeUndefined();
  });
});
