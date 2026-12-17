import { loadKernels } from '@kernels/load';
import RAPIER from '@dimforge/rapier3d-simd-compat';
import { Physics } from '@physics';
import { vec3 } from 'gl-matrix';
import { beforeAll, describe, expect, it } from 'vitest';
import { VortexComponent, type VortexLoop } from '../../../components/physics/VortexComponent';
import type { Eddies } from '../propAir';
import { SimpleAir } from '../props/models/air';
import { PropFacts } from '../props/facts/facts';
import { emptyInput, type VortexInput } from '../props/protocol';
import { driftVortex, shedLoop } from '../vortex';

const UNIT = 4;
const NOWHERE = [0, 0, 0] as const;
const still: Eddies = {
  at: () => vec3.create(),
  frequency: 1,
  phase: 0,
  offsets: [NOWHERE, NOWHERE, NOWHERE],
};

interface Shed {
  loop: VortexLoop;
  circulation: number;
  core: number;
}

// A swing's vortex (VortexComponent) its loops are shed onto in turn, its entity at the origin
function vortexOf(loops: Shed[]): VortexComponent {
  const vortex = new VortexComponent();
  for (const { loop, circulation, core } of loops) {
    expect(shedLoop(vortex, loop, circulation, core, 1e-6 * UNIT)).toBe(true);
  }
  return vortex;
}

// The vortex as the props take it, every loop `age` seconds old
function input(vortex: VortexComponent, age = 0): VortexInput {
  return {
    anchor: [0, 0, 0],
    root: [...vortex.root],
    tip: [...vortex.tip],
    circulation: [...vortex.circulation],
    core: [...vortex.core],
    age: vortex.age.map(() => age),
    unit: UNIT,
  };
}

// A loop 1 m × 1 m in y = 0 in world units, its way round right-handed about +y
function loop(circulation: number): VortexInput {
  return input(
    vortexOf([
      {
        loop: [
          [0, 0, 0],
          [0, 0, UNIT],
          [UNIT, 0, UNIT],
          [UNIT, 0, 0],
        ],
        circulation,
        core: 0.05,
      },
    ]),
  );
}

describe('the vortices a blade sheds, as the props feel them', () => {
  beforeAll(async () => {
    await RAPIER.init();
  });

  it('turn the air about the loop’s edges, in world units, and drive it through its middle', async () => {
    const facts = new PropFacts(RAPIER);
    facts.take({ ...emptyInput(), dt: 1 / 60, vortices: [loop(1)] });
    const air = new SimpleAir(facts, await loadKernels());
    const middle = air.velocity(vec3.create(), [UNIT / 2, 0, UNIT / 2], 0, still);
    // Right-handed about +y: the air runs up through it
    expect(middle[1]).toBeGreaterThan(0);
    // Near one edge it turns about it as a long line does, Γ/(2πd), in world units a second
    const d = 0.2;
    const near = air.velocity(vec3.create(), [UNIT / 2, d * UNIT, 0], 0, still);
    const line = (1 / (2 * Math.PI * d)) * UNIT;
    expect(Math.hypot(...near)).toBeGreaterThan(0.5 * line);
    expect(Math.hypot(...near)).toBeLessThan(1.5 * line);
    expect(air.mayReach(0.5 * line)).toBe(true);
    // Far beyond its reach it moves nothing
    const far = air.velocity(vec3.create(), [50 * UNIT, 0, 0], 0, still);
    expect(Array.from(far)).toEqual([0, 0, 0]);
  });

  it('spread as they age and are gone once they have fallen apart, their energy spent', () => {
    const facts = new PropFacts(RAPIER);
    facts.take({ ...emptyInput(), dt: 1 / 60, vortices: [loop(1)] });
    const first = facts.vortices.speed();
    expect(first).toBeCloseTo(Physics.Fluid.Vortex.peakSpeed(1, 0.05) * UNIT, 1);
    const aged = (age: number) => ({ ...loop(1), age: [age] });
    facts.take({ ...emptyInput(), dt: 0.5, vortices: [aged(0.5)] });
    expect(facts.vortices.speed()).toBeLessThan(first);
    let age = 0.5;
    for (let i = 0; i < 100 && facts.vortices.ribbons.length > 0; i++) {
      age += 0.5;
      facts.take({ ...emptyInput(), dt: 0.5, vortices: [aged(age)] });
    }
    expect(facts.vortices.ribbons).toHaveLength(0);
  });

  it('ride the air they lie in', () => {
    const vortex = vortexOf([
      {
        loop: [
          [0, 0, 0],
          [0, 0, UNIT],
          [UNIT, 0, UNIT],
          [UNIT, 0, 0],
        ],
        circulation: 1,
        core: 0.05,
      },
    ]);
    driftVortex(vortex, [0, 0, 0], (out) => vec3.set(out, UNIT, 0, 0), 0.5);
    expect(vortex.root[0]).toBeCloseTo(0.5 * UNIT, 9);
  });

  // A blade 1 m long swinging 0.25 m a frame along x: the loop of frame `i`, as sweepVortex
  // winds it (near end then, near end now, far end now, far end then)
  const frame = (i: number, circulation: number, core = 0.02): Shed => ({
    loop: [
      [0.25 * i * UNIT, 0, 0],
      [0.25 * (i + 1) * UNIT, 0, 0],
      [0.25 * (i + 1) * UNIT, 0, UNIT],
      [0.25 * i * UNIT, 0, UNIT],
    ],
    circulation,
    core,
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
          loop[e] as number[],
          loop[(e + 1) % 4] as number[],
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
    const vortex = vortexOf(Array.from({ length: FRAMES }, (_, i) => frame(i, 10)));
    facts.take({ ...emptyInput(), dt: 0, vortices: [input(vortex)] });
    expect(facts.vortices.ribbons).toHaveLength(1);
    // A straight swing: the two rungs and a chord a trail
    expect(facts.vortices.ribbons[0].count).toBe(4);
    for (const age of [0, 2]) {
      if (age > 0) facts.take({ ...emptyInput(), dt: age, vortices: [input(vortex, age)] });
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
    const vortex = vortexOf(turns.map((turn, i) => frame(i, turn)));
    facts.take({ ...emptyInput(), dt: 0, vortices: [input(vortex)] });
    const mean = turns.reduce((a, b) => a + b) / turns.length;
    for (const point of points) {
      const air = facts.vortices.addVelocity(vec3.create(), point);
      const each = alone(point, mean, 0);
      for (let k = 0; k < 3; k++) expect(air[k]).toBeCloseTo(each[k], 3);
    }
  });

  it('start anew where a blade’s frames do not follow on', () => {
    const vortex = vortexOf([frame(0, 10), frame(1, 10)]);
    const { loop, circulation, core } = frame(5, 10);
    expect(shedLoop(vortex, loop, circulation, core, 1e-6 * UNIT)).toBe(false);
    expect(vortex.age).toHaveLength(2);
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
    facts.take({ ...emptyInput(), dt: 0.9 * age, vortices: [{ ...loop(10), age: [0.9 * age] }] });
    expect(facts.vortices.ribbons).toHaveLength(1);
    facts.take({ ...emptyInput(), dt: 0.2 * age, vortices: [{ ...loop(10), age: [1.1 * age] }] });
    expect(facts.vortices.ribbons).toHaveLength(0);
  });
});
