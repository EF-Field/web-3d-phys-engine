import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../../content/standard';
import { compileRules } from '../../core/rules';
import { airTotals, createAirGrid, settleAir } from '../air';
import { gatherForces, kickPush } from '../forces';
import { airVelocityAt, pushAir } from '../momentum';
import { advanceAir } from '../step';

const rules = compileRules(STANDARD_CONTENT);

// 4 m × 2 m × 4 m of open air in 20 cm cells, its floor at y = 0
function field() {
  const air = createAirGrid(rules, {
    size: [20, 10, 20],
    cellSize: 0.2,
    atmosphere: {
      temperature: 293.15,
      pressure: 101325,
      composition: { nitrogen: 0.79, oxygen: 0.21 },
    },
    open: { sides: true, top: true },
  });
  settleAir(rules, air);
  return air;
}

function run(air: ReturnType<typeof field>, seconds: number, forces = gatherForces(air, [])) {
  for (let t = 0; t < seconds; t += 0.02) advanceAir(rules, air, 0.02, undefined, forces);
}

describe('the medium forces', () => {
  it('an attractor draws the air around in at about its speed, and sends it out of the book', () => {
    const air = field();
    const forces = gatherForces(air, [
      { kind: 'attract', center: [2, 0, 2], radius: 1.2, height: 0.6, speed: 2 },
    ]);
    const before = airTotals(air);
    const boundaryBefore = air.ledger.boundary.slice();
    run(air, 0.3, forces);
    // Inward along the ground, half the radius out on either side
    const east = airVelocityAt(air, [2.6, 0.3, 2]);
    const west = airVelocityAt(air, [1.4, 0.3, 2]);
    expect(east[0]).toBeLessThan(-0.8);
    expect(west[0]).toBeGreaterThan(0.8);
    expect(east[0]).toBeGreaterThan(-4);
    // Weaker well beyond the radius
    expect(Math.abs(airVelocityAt(air, [3.8, 0.3, 2])[0])).toBeLessThan(Math.abs(east[0]));
    // What the grid holds changed by what its book says crossed the boundary
    const after = airTotals(air);
    for (const s of air.gases) {
      const crossed = air.ledger.boundary[s] - boundaryBefore[s];
      expect(after.masses[s] - before.masses[s]).toBeCloseTo(crossed, 6);
    }
  });

  it('a damping place slows the air moving through it', () => {
    const damped = field();
    const free = field();
    for (const air of [damped, free]) {
      pushAir(air, [
        kickPush({ kind: 'box', center: [2, 1, 2], size: [1.2, 0.8, 1.2] }, [3, 0, 0], 1.2),
      ]);
    }
    const forces = gatherForces(damped, [
      { kind: 'damp', shape: { kind: 'sphere', center: [2, 1, 2], radius: 1.5 }, rate: 6 },
    ]);
    run(damped, 0.2, forces);
    run(free, 0.2);
    const slow = airVelocityAt(damped, [2, 1, 2])[0];
    const fast = airVelocityAt(free, [2, 1, 2])[0];
    expect(fast).toBeGreaterThan(0.5);
    expect(slow).toBeLessThan(0.5 * fast);
  });

  it('an upward force on a column of air above the ground lifts it in the middle', () => {
    const air = field();
    const forces = gatherForces(air, [
      {
        kind: 'accelerate',
        shape: { kind: 'cylinder', base: [2, 0, 2], radius: 0.6, height: 1 },
        acceleration: [0, 20, 0],
      },
    ]);
    run(air, 0.2, forces);
    expect(airVelocityAt(air, [2, 0.5, 2])[1]).toBeGreaterThan(1);
  });
});
