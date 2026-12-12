import { Physics } from '@physics';
import { describe, expect, it } from 'vitest';
import { impactBlast, sweepPush, wakePush } from '../castPushes';

describe('what a move gives the air', () => {
  // A blade 1.2 m long and 0.15 m across, its broad side carried 0.25 m along x in a frame
  const before = [0, 1, 0, 0, 1, 1.2];
  const from = [0.25, 1, 0];
  const to = [0.25, 1, 1.2];

  it('gives the swept air the blade’s speed times its share, along its way', () => {
    const push = sweepPush(before, from, to, 0.075, 0.15, 1 / 60, 0.6, Infinity)!;
    const air = Physics.const.AIR_DENSITY * 1.2 * 0.15 * 0.25;
    expect(push.impulse[0]).toBeCloseTo(air * 15 * 0.6, 6);
    expect(push.impulse[1]).toBe(0);
    expect(push.impulse[2]).toBe(0);
    // The capsule runs along the blade between its two places, wide enough to hold both
    expect(push.shape).toEqual({
      kind: 'capsule',
      from: [0.125, 1, 0],
      to: [0.125, 1, 1.2],
      radius: 0.075 + 0.125,
    });
  });

  it('gives no more than the weapon has left to give', () => {
    const push = sweepPush(before, from, to, 0.075, 0.15, 1 / 60, 6, 0.1)!;
    expect(Math.hypot(...push.impulse)).toBeCloseTo(0.1, 9);
    expect(sweepPush(before, from, to, 0.075, 0.15, 1 / 60, 6, 0)).toBeUndefined();
    expect(sweepPush(before, [0, 1, 0], [0, 1, 1.2], 0.075, 0.15, 1 / 60, 1, 1)).toBeUndefined();
  });

  it('turns an impact’s energy into the air’s outward momentum, further and faster the stronger', () => {
    const blast = impactBlast([1, 0, 2], 1000)!;
    const { radius, height } = blast.shape;
    expect(blast.shape.base).toEqual([1, 0, 2]);
    expect(height).toBeCloseTo(radius / 2, 12);
    const air = Physics.const.AIR_DENSITY * Math.PI * radius * radius * height;
    expect(blast.impulse).toBeCloseTo(air * blast.speed, 9);
    expect(0.5 * air * blast.speed ** 2).toBeCloseTo(1000, 6);
    // Thirty-two times the energy: twice as far, twice as fast (both as E^(1/5))
    const stronger = impactBlast([1, 0, 2], 32000)!;
    expect(stronger.shape.radius).toBeCloseTo(2 * radius, 9);
    expect(stronger.speed).toBeCloseTo(2 * blast.speed, 9);
    expect(impactBlast([0, 0, 0], 0)).toBeUndefined();
  });

  it('gives the air a walker’s drag, and nothing to air going along with it', () => {
    const push = wakePush([0, 0, 0], [0.05, 0, 0], 0.065, 1.65, 1 / 60, [0, 0, 0])!;
    expect(push.impulse[0]).toBeGreaterThan(0);
    expect(push.shape.kind).toBe('capsule');
    expect(wakePush([0, 0, 0], [0.05, 0, 0], 0.065, 1.65, 1 / 60, [3, 0, 0])).toBeUndefined();
    // Put somewhere else, not moved
    expect(wakePush([0, 0, 0], [5, 0, 0], 0.065, 1.65, 1 / 60, [0, 0, 0])).toBeUndefined();
  });
});
