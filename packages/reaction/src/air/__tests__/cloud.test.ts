import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../../content/standard';
import { compileRules } from '../../core/rules';
import { airTotals, atmosphereDensity, createAirGrid, settleAir } from '../air';
import { layCloud } from '../cloud';
import { advanceAir } from '../step';

const rules = compileRules(STANDARD_CONTENT);
const water = rules.substance('water').index;

function field(humidity: number) {
  return createAirGrid(rules, {
    size: [16, 10, 16],
    cellSize: 0.25,
    atmosphere: {
      temperature: 293.15,
      pressure: 101325,
      composition: { nitrogen: 0.79, oxygen: 0.21 },
      humidity: { water: humidity },
    },
    open: { sides: true, top: true },
  });
}

const CLOUD = {
  puffs: [
    { center: [2, 1, 2] as [number, number, number], radius: 0.7 },
    { center: [2.5, 0.8, 2] as [number, number, number], radius: 0.5 },
  ],
  water: 0.006,
  weight: 0.001,
};
// Within the first puff
const INSIDE = 8 + 16 * (4 + 10 * 8);

type Air = ReturnType<typeof field>;

const drops = (air: Air) =>
  air.condensed.subarray(water * air.cells, (water + 1) * air.cells).reduce((a, b) => a + b, 0);

// m of the droplets' middle over the floor
function height(air: Air): number {
  let sum = 0;
  for (let c = 0; c < air.cells; c++) {
    sum += air.condensed[water * air.cells + c] * (Math.floor(c / air.nx) % air.ny) * air.cellSize;
  }
  return sum / drops(air);
}

describe('a cloud laid in the air', () => {
  it('holds the droplets, the pressure and the weight it was laid with', () => {
    const air = field(1);
    const laid = layCloud(rules, air, CLOUD);
    settleAir(rules, air);
    expect(drops(air) / laid).toBeGreaterThan(0.97);
    expect(drops(air) / laid).toBeLessThan(1.03);
    expect(air.condensed[water * air.cells + INSIDE] / air.cellSize ** 3).toBeCloseTo(0.006, 5);
    expect(air.density[INSIDE] - atmosphereDensity(air)).toBeCloseTo(0.001, 5);
    expect(air.cellPressure[INSIDE] / 101325).toBeCloseTo(1, 4);
    expect(air.temperature[INSIDE]).toBeGreaterThan(293.15);
  });

  it('books what it brought', () => {
    const air = field(1);
    const before = airTotals(air);
    layCloud(rules, air, CLOUD);
    const after = airTotals(air);
    for (const s of air.gases) {
      expect(after.masses[s] - before.masses[s]).toBeCloseTo(air.ledger.deposited[s], 9);
    }
    expect(after.enthalpy - before.enthalpy).toBeCloseTo(air.ledger.depositedEnthalpy, 3);
  });

  it('lasts in saturated air, and is taken up by dry air', () => {
    const left = [1, 0].map((humidity) => {
      const air = field(humidity);
      const laid = layCloud(rules, air, CLOUD);
      for (let i = 0; i < 100; i++) advanceAir(rules, air, 0.1);
      return drops(air) / laid;
    });
    expect(left[0]).toBeGreaterThan(0.6);
    expect(left[1]).toBeLessThan(0.1);
  });

  it('sinks by its weight and rises without it', () => {
    const after = [0.004, -0.004].map((weight) => {
      const air = field(1);
      layCloud(rules, air, { ...CLOUD, weight });
      settleAir(rules, air);
      const start = height(air);
      for (let i = 0; i < 20; i++) advanceAir(rules, air, 0.1);
      return height(air) - start;
    });
    expect(after[0]).toBeLessThan(0);
    expect(after[1]).toBeGreaterThan(0);
  });
});
