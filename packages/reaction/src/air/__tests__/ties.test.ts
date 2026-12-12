import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../../content/standard';
import { compileRules } from '../../core/rules';
import { airTotals, cellOf, createAirGrid, settleAir, type Air } from '../air';
import { advanceAir } from '../step';
import { type AirTie, createTieSums, gatherTies, relaxTies, tieExchange } from '../ties';

const rules = compileRules(STANDARD_CONTENT);

function box(cellSize = 0.035): Air {
  const air = createAirGrid(rules, {
    size: [4, 4, 4],
    cellSize,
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

describe('ties between bodies and the air', () => {
  it('relaxes a cell toward its bodies and never past them, however long the step', () => {
    const air = box();
    const cell = cellOf(air, 1, 1, 1);
    const capacity = air.heatCapacity[cell];
    // A leaf at 700 °C: h·A ≈ 0.1 W/K into a cell of ≈ 0.05 J/K, a time constant of 0.5 s
    const ties = new Map<string, AirTie>([
      ['hot', { cells: [cell], conductances: [0.1], temperature: 973.15 }],
      ['cold', { cells: [cell], conductances: [0.3], temperature: 273.15 }],
    ]);
    const target = (0.1 * 973.15 + 0.3 * 273.15) / 0.4;
    const sums = createTieSums(air);
    const before = air.enthalpy[cell];
    relaxTies(air, gatherTies(air, ties.values()), 30, sums);
    settleAir(rules, air);
    expect(capacity).toBeGreaterThan(0);
    expect(air.temperature[cell]).toBeGreaterThan(293.15);
    expect(air.temperature[cell]).toBeLessThanOrEqual(target + 1e-6);
    expect(air.temperature[cell]).toBeCloseTo(target, 2);

    // The bodies get together what the cell gave; the hot one gave, the cold one took
    const exchanged = tieExchange(ties, sums, air.cells);
    const given = air.enthalpy[cell] - before;
    expect(exchanged.get('hot')! + exchanged.get('cold')!).toBeCloseTo(-given, 6);
    expect(exchanged.get('hot')!).toBeLessThan(0);
    expect(exchanged.get('cold')!).toBeGreaterThan(0);
  });

  it('keeps the books of a stiff tie stepped with the air, the body booked after each update', () => {
    const air = box();
    const cell = cellOf(air, 1, 1, 1);
    const start = airTotals(air).enthalpy;
    // A body far heavier than the cell, held hot over each update and booked after it
    const capacity = 2;
    let temperature = 773.15;
    let got = 0;
    for (let i = 0; i < 120; i++) {
      const ties = new Map([['body', { cells: [cell], conductances: [0.1], temperature }]]);
      const into = advanceAir(rules, air, 1 / 60, ties).get('body')!;
      got += into;
      temperature += into / capacity;
      for (const t of air.temperature) {
        expect(t).toBeGreaterThan(290);
        expect(t).toBeLessThan(temperature + 1e-6);
      }
    }
    expect(got).toBeLessThan(0);
    expect(airTotals(air).enthalpy - start).toBeCloseTo(-got, 4);
    expect(air.ledger.heat).toBeCloseTo(-got, 6);
  });
});
