import { vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import type { ProjectileTemplate } from '../../../components/combat/SkillSpawnsComponent';
import { launchProjectile, projectileFinished, stepProjectile } from '../projectileFlight';

const STEP = 1 / 30;
// A frame's worth of float error: thirty steps of 1/30 s fall short of a second
const SLACK = 1;
const flat = () => 1;

function template(overrides: Partial<ProjectileTemplate> = {}): ProjectileTemplate {
  return {
    id: 'shot',
    motion: { kind: 'straight' },
    speed: 10,
    speedCurve: flat,
    speedScaleWithDistance: undefined,
    finishOnReach: true,
    keepMoveOnReach: false,
    finishDuration: 0,
    finishDistance: 0,
    skill: 'projectile:shot',
    radius: 0.2,
    sounds: {},
    onHit: [],
    onReach: [],
    ...overrides,
  };
}

const round = (v: ArrayLike<number>) => Array.from(v, (x) => +x.toFixed(4) + 0);

function fly(flight: ReturnType<typeof launchProjectile>, frames: number) {
  for (let i = 0; i < frames; i++) stepProjectile(flight, STEP);
}

describe('projectileFlight', () => {
  it('flies a straight line at its speed, in world units, and finishes on reaching', () => {
    // 2 world units a metre: 10 m/s is 20 units/s, 2/3 of a unit a frame
    const flight = launchProjectile(template(), [0, 0, 0], [0, 0, 20], 2, Math.random);
    fly(flight, 15);
    expect(round(flight.position)).toEqual([0, 0, 10]);
    expect(projectileFinished(flight)).toBe(false);
    fly(flight, 15 + SLACK);
    expect(round(flight.position)).toEqual([0, 0, 20]);
    expect(flight.reached).toBe(true);
    expect(projectileFinished(flight)).toBe(true);
  });

  it('scales its speed by the speed curve and the launch distance', () => {
    const flight = launchProjectile(
      template({ speedCurve: () => 0.5, speedScaleWithDistance: (d) => d / 10 }),
      [0, 0, 0],
      [0, 0, 20],
      1,
      Math.random,
    );
    // 10 m/s × 0.5 × (20 / 10)
    fly(flight, 15);
    expect(round(flight.position)).toEqual([0, 0, 5]);
  });

  it('keeps moving along its heading past the target when it keeps moving on reach', () => {
    const flight = launchProjectile(
      template({ finishOnReach: false, keepMoveOnReach: true }),
      [0, 0, 0],
      [1, 0, 0],
      1,
      Math.random,
    );
    fly(flight, 30);
    expect(flight.reached).toBe(true);
    expect(round(flight.position)).toEqual([10, 0, 0]);
    expect(round(flight.heading)).toEqual([1, 0, 0]);
  });

  it('finishes on its finish duration or distance', () => {
    const timed = launchProjectile(
      template({ finishOnReach: false, finishDuration: 0.5 }),
      [0, 0, 0],
      [0, 0, 100],
      1,
      Math.random,
    );
    fly(timed, 14);
    expect(projectileFinished(timed)).toBe(false);
    fly(timed, 1 + SLACK);
    expect(projectileFinished(timed)).toBe(true);
    const far = launchProjectile(
      template({ finishOnReach: false, finishDistance: 3 }),
      [0, 0, 0],
      [0, 0, 100],
      2,
      Math.random,
    );
    fly(far, 8);
    expect(projectileFinished(far)).toBe(false);
    fly(far, 1 + SLACK);
    expect(projectileFinished(far)).toBe(true);
  });

  it('lands a speed-and-gravity parabola on its target at the ground speed', () => {
    const flight = launchProjectile(
      template({ motion: { kind: 'parabola', by: 'speedAndGravity', gravity: 9.8 } }),
      [0, 0, 0],
      [0, 2, 10],
      1,
      Math.random,
    );
    expect(flight.travelDuration).toBeCloseTo(1);
    fly(flight, 15);
    // Half way: z at 5, y = vy·t − g·t²/2 with vy = 2 + 4.9
    expect(flight.position[2]).toBeCloseTo(5);
    expect(flight.position[1]).toBeCloseTo(6.9 * 0.5 - 4.9 * 0.25);
    fly(flight, 15 + SLACK);
    expect(round(flight.position)).toEqual([0, 2, 10]);
    expect(projectileFinished(flight)).toBe(true);
  });

  it('tops a vertex-and-duration parabola at its vertex offset above the higher end', () => {
    const flight = launchProjectile(
      template({
        motion: { kind: 'parabola', by: 'vertexAndDuration', travelDuration: 1, vertexYOffset: 3 },
      }),
      [0, 0, 0],
      [0, 0, 6],
      1,
      Math.random,
    );
    let top = 0;
    for (let i = 0; i < 30; i++) {
      stepProjectile(flight, STEP);
      top = Math.max(top, flight.position[1]);
    }
    expect(top).toBeCloseTo(3, 2);
    expect(round(flight.position)).toEqual([0, 0, 6]);
  });

  it('runs a Bézier curve from the start to the target through its control point', () => {
    // A control point half way along, a metre off the line: the curve bends half a metre off
    // it at its middle and ends on the target
    const flight = launchProjectile(
      template({
        motion: {
          kind: 'bezier',
          mids: [{ ratio: [0.5, 0.5], angle: [90, 90], radius: [1, 1], scaledRadius: false }],
        },
      }),
      [0, 0, 0],
      [0, 0, 10],
      1,
      () => 0,
    );
    const mid = flight.mids[0];
    expect(vec3.length(vec3.fromValues(mid[0], mid[1], 0))).toBeCloseTo(1);
    fly(flight, 15);
    expect(vec3.length(vec3.fromValues(flight.position[0], flight.position[1], 0))).toBeCloseTo(
      0.5,
    );
    fly(flight, 15);
    expect(round(flight.position)).toEqual([0, 0, 10]);
  });
});
