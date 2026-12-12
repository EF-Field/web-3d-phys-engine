import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../../content/standard';
import { compileRules } from '../../core/rules';
import { type Air, airTotals, cellOf, createAirGrid, settleAir } from '../air';
import { airVelocityAt, pushAir } from '../momentum';
import { advanceAir } from '../step';
import { shiftAir, windowShift } from '../window';

const rules = compileRules(STANDARD_CONTENT);

function room(): Air {
  const air = createAirGrid(rules, {
    size: [8, 6, 8],
    cellSize: 0.25,
    origin: [-1, 0, -1],
    atmosphere: {
      temperature: 293.15,
      pressure: 101325,
      composition: { nitrogen: 0.79, oxygen: 0.21 },
    },
  });
  settleAir(rules, air);
  return air;
}

function books(air: Air) {
  const now = airTotals(air);
  const { ledger } = air;
  let mass = 0;
  for (const s of air.gases) mass += now.masses[s] - ledger.boundary[s];
  return { mass, energy: now.enthalpy - ledger.boundaryEnthalpy - ledger.heat };
}

describe('the air window', () => {
  it('keeps the air where it is in the world when it moves', () => {
    const air = room();
    const start = books(air);
    air.enthalpy[cellOf(air, 4, 1, 4)] += 500;
    air.ledger.heat += 500;
    pushAir(air, [
      {
        shape: { kind: 'box', center: [0.1, 0.4, 0.1], size: [0.5, 0.5, 0.5] },
        impulse: [0.4, 0, 0.2],
      },
    ]);
    for (let i = 0; i < 6; i++) advanceAir(rules, air, 1 / 60);

    const points: [number, number, number][] = [
      [0.1, 0.4, 0.1],
      [0.4, 0.6, -0.2],
      [-0.3, 0.3, 0.3],
    ];
    const before = points.map((point) => airVelocityAt(air, point));
    const warm = air.temperature[cellOf(air, 4, 1, 4)];
    shiftAir(air, 2, -1);

    expect(air.origin).toEqual([-0.5, 0, -1.25]);
    // Whatever was laid on the cells for the old place knows to lay itself again
    expect(air.moves).toBe(1);
    points.forEach((point, k) => {
      const after = airVelocityAt(air, point);
      for (let axis = 0; axis < 3; axis++) expect(after[axis]).toBeCloseTo(before[k][axis], 12);
    });
    expect(air.temperature[cellOf(air, 2, 1, 5)]).toBe(warm);
    // The cells it came to cover are the atmosphere at rest
    expect(air.temperature[cellOf(air, 7, 3, 3)]).toBeCloseTo(293.15, 9);
    expect(air.u[8 + 9 * (3 + 6 * 3)]).toBe(0);
    // What it left behind and what it took in crossed the boundary
    const end = books(air);
    expect(Math.abs(end.mass - start.mass)).toBeLessThan(1e-9);
    expect(Math.abs(end.energy - start.energy)).toBeLessThan(1e-4);

    for (let i = 0; i < 6; i++) advanceAir(rules, air, 1 / 60);
    for (const value of air.temperature) expect(Number.isFinite(value)).toBe(true);
  });

  it('is all atmosphere after a move past its own size', () => {
    const air = room();
    air.enthalpy[cellOf(air, 4, 1, 4)] += 500;
    settleAir(rules, air);
    shiftAir(air, -20, 3);
    for (const value of air.temperature) expect(value).toBeCloseTo(293.15, 9);
  });

  it('moves by the whole cells its middle is off the point it follows', () => {
    const air = room();
    expect(windowShift(air, [0.2, 1, -0.2])).toEqual([0, -0]);
    expect(windowShift(air, [0.6, 1, -0.3])).toEqual([2, -1]);
    shiftAir(air, 2, -1);
    expect(windowShift(air, [0.6, 1, -0.3]).map(Math.abs)).toEqual([0, 0]);
  });
});
