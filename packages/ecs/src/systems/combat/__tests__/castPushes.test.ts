import { Physics } from '@physics';
import { describe, expect, it } from 'vitest';
import { impactBlast, sweepPush, sweepVortex, wakeDrag } from '../castPushes';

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

  it('sheds no vortex from a blade met flat on or edge on: its face then only drags', () => {
    expect(sweepVortex(before, from, to, [1, 0, 0], 0.15, 1 / 60, 1, Infinity)).toBeUndefined();
    expect(sweepVortex(before, from, to, [0, 1, 0], 0.15, 1 / 60, 1, Infinity)).toBeUndefined();
  });

  it('sheds about the swept quad the circulation its tilted face binds, turning with its lift', () => {
    // The face turned 5° from the blade's way, toward +y: the air it lifts goes up
    const angle = (5 * Math.PI) / 180;
    const normal = [Math.sin(angle), Math.cos(angle), 0];
    const shed = sweepVortex(before, from, to, normal, 0.15, 1 / 60, 1, Infinity)!;
    // Held to the face: Γ = ½·c·U·2π·sin α
    const bound = 0.5 * 0.15 * 15 * 2 * Math.PI * Math.sin(angle);
    const { vortex } = shed;
    // The quad 0.25 × 1.2 lies in y = 1, its way round from -x… to +z: its area along -y, so
    // the air driven up through it turns the loop the other way round
    expect(vortex.circulation).toBeCloseTo(-bound, 9);
    expect(shed.impulse).toBeCloseTo(Physics.const.AIR_DENSITY * bound * 0.25 * 1.2, 9);
    expect(vortex.core).toBeCloseTo(0.075, 12);
    expect(vortex.loop[0]).toEqual([0, 1, 0]);
    expect(vortex.loop[2]).toEqual([0.25, 1, 1.2]);
    // Turned the other way, the air goes down and the loop turns the other way round
    const below = sweepVortex(
      before,
      from,
      to,
      [normal[0], -normal[1], 0],
      0.15,
      1 / 60,
      1,
      Infinity,
    )!;
    expect(below.vortex.circulation).toBeCloseTo(bound, 9);
    const capped = sweepVortex(before, from, to, normal, 0.15, 1 / 60, 10, 0.01)!;
    expect(capped.impulse).toBeCloseTo(0.01, 12);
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
    const dt = 1 / 60;
    const drag = wakeDrag([0, 0, 0], [0.05, 0, 0], 0.065, 1.65, dt, [0, 0, 0])!;
    expect(drag.toward).toEqual([0.05 / dt, 0, 0]);
    expect(drag.shape.kind).toBe('capsule');
    // ½·ρ·C_d·A·v²·dt of momentum, to the first order of a short step
    const given = drag.taken * 3 * Physics.const.AIR_DENSITY * Physics.Volume.measure(drag.shape);
    const area = Physics.Fluid.Upright.dragArea(Math.sqrt(0.065 / 1.65), 1.65);
    const force = 0.5 * Physics.const.AIR_DENSITY * area * 9;
    expect(given / (force * dt)).toBeLessThan(1);
    expect(given / (force * dt)).toBeGreaterThan(1 - 2 * drag.taken);
    expect(wakeDrag([0, 0, 0], [0.05, 0, 0], 0.065, 1.65, dt, [3, 0, 0])).toBeUndefined();
    // Put somewhere else, not moved
    expect(wakeDrag([0, 0, 0], [5, 0, 0], 0.065, 1.65, dt, [0, 0, 0])).toBeUndefined();
  });

  it('stills a wind past a standing body at most, however hard it blows and long the step', () => {
    let last = 0;
    for (const wind of [1, 10, 100, 1e6]) {
      const drag = wakeDrag([0, 0, 0], [0, 0, 0], 0.065, 1.65, 1 / 15, [wind, 0, 0])!;
      expect(drag.toward).toEqual([0, 0, 0]);
      expect(drag.taken).toBeGreaterThan(last);
      expect(drag.taken).toBeLessThan(1);
      last = drag.taken;
    }
  });
});
