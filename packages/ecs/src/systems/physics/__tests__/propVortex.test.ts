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
    const first = facts.vortexSpeed();
    expect(first).toBeCloseTo(Physics.Fluid.Vortex.peakSpeed(1, 0.05) * UNIT, 1);
    facts.take({ ...emptyInput(), dt: 0.5 });
    expect(facts.vortexSpeed()).toBeLessThan(first);
    for (let i = 0; i < 100 && facts.vortices.length > 0; i++)
      facts.take({ ...emptyInput(), dt: 0.5 });
    expect(facts.vortices).toHaveLength(0);
  });

  it('ride the air they lie in', () => {
    const facts = new PropFacts(RAPIER);
    facts.take({ ...emptyInput(), dt: 0.5, vortices: [loop(1)] });
    facts.driftVortices((out) => vec3.set(out, UNIT, 0, 0));
    expect(facts.vortices[0].loop[0]).toBeCloseTo(0.5 * UNIT, 9);
  });
});
