import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../../content/standard';
import { compileRules } from '../../core/rules';
import { phaseEnthalpy } from '../../core/substance';
import { airTotals, cellOf, createAirGrid, settleAir, type Air } from '../air';
import { type AirDraw, drawFromAir } from '../draws';

const rules = compileRules(STANDARD_CONTENT);
const oxygen = rules.substance('oxygen');

function box(): Air {
  const air = createAirGrid(rules, {
    size: [4, 4, 4],
    cellSize: 0.035,
    open: { sides: false, top: false },
    atmosphere: {
      temperature: 293.15,
      pressure: 101325,
      composition: { nitrogen: 0.79, oxygen: 0.21 },
    },
  });
  settleAir(rules, air);
  return air;
}

describe('draws of gas out of the air', () => {
  it('hands over gas at the cell’s own temperature, shared by demand, no more than it holds', () => {
    const air = box();
    const cell = cellOf(air, 1, 1, 1);
    air.enthalpy[cell] += 40;
    settleAir(rules, air);
    const temperature = air.temperature[cell];
    const held = air.masses[oxygen.index * air.cells + cell];
    const start = airTotals(air);
    const draws = new Map<string, AirDraw>([
      ['a', { cells: [cell], masses: new Map([[oxygen.index, [held]]]) }],
      ['b', { cells: [cell], masses: new Map([[oxygen.index, [held]]]) }],
    ]);
    const drawn = drawFromAir(rules, air, draws);

    const a = drawn.get('a')!;
    const b = drawn.get('b')!;
    expect(a.masses.get(oxygen.index)).toBeCloseTo(held / 2, 12);
    expect(b.masses.get(oxygen.index)).toBeCloseTo(held / 2, 12);
    expect(a.enthalpy / (held / 2)).toBeCloseTo(phaseEnthalpy(oxygen, oxygen.gas, temperature), 6);
    expect(air.masses[oxygen.index * air.cells + cell]).toBe(0);
    expect(air.temperature[cell]).toBeCloseTo(temperature, 6);
    expect(air.ledger.unmet[oxygen.index]).toBeCloseTo(held, 12);

    const now = airTotals(air);
    expect(start.masses[oxygen.index] - now.masses[oxygen.index]).toBeCloseTo(held, 12);
    expect(start.enthalpy - now.enthalpy).toBeCloseTo(a.enthalpy + b.enthalpy, 8);
  });
});
