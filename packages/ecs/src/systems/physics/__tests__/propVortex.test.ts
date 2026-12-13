import RAPIER from '@dimforge/rapier3d-simd-compat';
import { Physics } from '@physics';
import { vec3 } from 'gl-matrix';
import { beforeAll, describe, expect, it } from 'vitest';
import { SimpleAir } from '../props/air';
import { PropFacts } from '../props/facts';
import { emptyInput, type VortexInput } from '../props/protocol';

const UNIT = 4;
const still = () => vec3.create();

// A loop 1 m × 1 m in y = 0 in world units, its way round right-handed about +y
function loop(circulation: number): VortexInput {
  return {
    loop: [
      [0, 0, 0],
      [0, 0, UNIT],
      [UNIT, 0, UNIT],
      [UNIT, 0, 0],
    ],
    circulation,
    core: 0.05,
    unit: UNIT,
  };
}

describe('the vortices a blade sheds, as the props feel them', () => {
  beforeAll(async () => {
    await RAPIER.init();
  });

  it('turn the air about the loop’s edges, in world units, and drive it through its middle', () => {
    const facts = new PropFacts(RAPIER);
    facts.take({ ...emptyInput(), dt: 1 / 60, vortices: [loop(1)] });
    const air = new SimpleAir(facts);
    const middle = air.velocity(vec3.create(), [UNIT / 2, 0, UNIT / 2], 0, still, vec3.create());
    // Right-handed about +y: the air runs up through it
    expect(middle[1]).toBeGreaterThan(0);
    // Near one edge it turns about it as a long line does, Γ/(2πd), in world units a second
    const d = 0.2;
    const near = air.velocity(vec3.create(), [UNIT / 2, d * UNIT, 0], 0, still, vec3.create());
    const line = (1 / (2 * Math.PI * d)) * UNIT;
    expect(Math.hypot(...near)).toBeGreaterThan(0.5 * line);
    expect(Math.hypot(...near)).toBeLessThan(1.5 * line);
    expect(air.mayReach(0.5 * line)).toBe(true);
    // Far beyond its reach it moves nothing
    const far = air.velocity(vec3.create(), [50 * UNIT, 0, 0], 0, still, vec3.create());
    expect(Array.from(far)).toEqual([0, 0, 0]);
  });

  it('spread as they age and are gone once their fastest air is slow', () => {
    const facts = new PropFacts(RAPIER);
    facts.take({ ...emptyInput(), dt: 1 / 60, vortices: [loop(1)] });
    const first = facts.vortices.speed();
    expect(first).toBeCloseTo(Physics.Fluid.Vortex.peakSpeed(1, 0.05) * UNIT, 1);
    facts.take({ ...emptyInput(), dt: 0.5 });
    expect(facts.vortices.speed()).toBeLessThan(first);
    for (let i = 0; i < 100 && facts.vortices.ribbons.length > 0; i++)
      facts.take({ ...emptyInput(), dt: 0.5 });
    expect(facts.vortices.ribbons).toHaveLength(0);
  });

  it('ride the air they lie in', () => {
    const facts = new PropFacts(RAPIER);
    facts.take({ ...emptyInput(), dt: 0.5, vortices: [loop(1)] });
    facts.vortices.drift((out) => vec3.set(out, UNIT, 0, 0), 0.5);
    expect(facts.vortices.ribbons[0].root[0]).toBeCloseTo(0.5 * UNIT, 9);
  });

  // A blade 1 m long swinging 0.25 m a frame along x: the loop of frame `i`, as sweepVortex
  // winds it (near end then, near end now, far end now, far end then)
  const frame = (i: number, circulation: number, core = 0.02): VortexInput => ({
    loop: [
      [0.25 * i * UNIT, 0, 0],
      [0.25 * (i + 1) * UNIT, 0, 0],
      [0.25 * (i + 1) * UNIT, 0, UNIT],
      [0.25 * i * UNIT, 0, UNIT],
    ],
    circulation,
    core,
    unit: UNIT,
  });
  const FRAMES = 8;
  // Every frame's loop on its own, all of one circulation and `age` old
  const alone = (point: [number, number, number], turn: number, age: number) => {
    const out = vec3.create();
    const core =
      Physics.Fluid.Vortex.spreadCore(0.02, turn, Physics.const.AIR_VISCOSITY, age) * UNIT;
    for (let i = 0; i < FRAMES; i++) {
      const loop = frame(i, turn).loop;
      for (let e = 0; e < 4; e++) {
        Physics.Fluid.Vortex.addSegmentVelocity(
          out,
          point,
          loop[e],
          loop[(e + 1) % 4],
          turn * UNIT * UNIT,
          core,
        );
      }
    }
    return out;
  };
  const points: [number, number, number][] = [
    [0.3 * UNIT, 0.1 * UNIT, 0.5 * UNIT],
    [1.1 * UNIT, 0.4 * UNIT, 0.2 * UNIT],
    [0.9 * UNIT, -0.05 * UNIT, 0.97 * UNIT],
    [3 * UNIT, 0.5 * UNIT, 0.5 * UNIT],
  ];

  it('are one loop a swing, about all the blade swept: its frames’ loops cancel between them', () => {
    const facts = new PropFacts(RAPIER);
    const shed = Array.from({ length: FRAMES }, (_, i) => frame(i, 10));
    facts.take({ ...emptyInput(), dt: 0, vortices: shed.slice(0, 3) });
    facts.take({ ...emptyInput(), dt: 0, vortices: shed.slice(3) });
    expect(facts.vortices.ribbons).toHaveLength(1);
    // A straight swing: the two rungs and a chord a trail
    expect(facts.vortices.ribbons[0].count).toBe(4);
    for (const age of [0, 2]) {
      if (age > 0) facts.take({ ...emptyInput(), dt: age });
      for (const point of points) {
        const air = facts.vortices.addVelocity(vec3.create(), point);
        const each = alone(point, 10, age);
        for (let k = 0; k < 3; k++) expect(air[k]).toBeCloseTo(each[k], 3);
      }
    }
  });

  it('turn with the circulation that carries their frames’ impulse', () => {
    const facts = new PropFacts(RAPIER);
    // Frames of one area each: the mean of their circulations
    const turns = [10, 13, 11, 8, 12, 10, 9, 11];
    facts.take({ ...emptyInput(), dt: 0, vortices: turns.map((turn, i) => frame(i, turn)) });
    const mean = turns.reduce((a, b) => a + b) / turns.length;
    for (const point of points) {
      const air = facts.vortices.addVelocity(vec3.create(), point);
      const each = alone(point, mean, 0);
      for (let k = 0; k < 3; k++) expect(air[k]).toBeCloseTo(each[k], 3);
    }
  });

  it('start anew where a blade’s frames do not follow on', () => {
    const facts = new PropFacts(RAPIER);
    facts.take({ ...emptyInput(), dt: 0, vortices: [frame(0, 10), frame(1, 10), frame(5, 10)] });
    expect(facts.vortices.ribbons).toHaveLength(2);
  });

  it('are of the turning only what is finer than the cells of the grid that carries the air', () => {
    const facts = new PropFacts(RAPIER);
    facts.take({ ...emptyInput(), dt: 0, vortices: [loop(10)] });
    const whole = facts.vortices.speed();
    // A core 0.05 m thick in cells 0.25 m wide fills π·0.05² / 0.25² of a face
    const cell = 0.25 * UNIT;
    facts.vortices.carried(cell);
    expect(facts.vortices.speed()).toBeCloseTo(whole * (1 - (Math.PI * 0.05 ** 2) / 0.25 ** 2), 6);
    // Spread over a whole face it is the grid's alone: a² = 0.25² / π
    const age =
      (0.25 ** 2 / Math.PI - 0.05 ** 2) /
      (4 * (Physics.const.AIR_VISCOSITY + Physics.Fluid.Vortex.SPREAD * 10));
    facts.take({ ...emptyInput(), dt: 0.9 * age });
    expect(facts.vortices.ribbons).toHaveLength(1);
    facts.take({ ...emptyInput(), dt: 0.2 * age });
    expect(facts.vortices.ribbons).toHaveLength(0);
  });
});
