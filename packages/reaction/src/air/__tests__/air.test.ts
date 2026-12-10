import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../../content/standard';
import { createBody } from '../../core/body';
import { createAir as createMedium } from '../../core/medium';
import { compileRules } from '../../core/rules';
import { phaseEnthalpy } from '../../core/substance';
import { airTotals, cellOf, createAirGrid, settleAir, type Air, type AirProps } from '../air';
import { depositIntoAir, sampleAir } from '../coupling';
import { stepAir } from '../step';

const rules = compileRules(STANDARD_CONTENT);
const oxygen = rules.substance('oxygen');
const smoke = rules.substance('smoke');
const water = rules.substance('water');
const DT = 1 / 30;

function room(overrides: Partial<AirProps> = {}): Air {
  return createAirGrid(rules, {
    size: [6, 8, 6],
    cellSize: 0.25,
    atmosphere: {
      temperature: 293.15,
      pressure: 101325,
      composition: { nitrogen: 0.79, oxygen: 0.21 },
      humidity: { water: 0.5 },
    },
    ...overrides,
  });
}

/** Heat one cell by `joules`, booked as heat a body gave. */
function heat(air: Air, cell: number, joules: number): void {
  air.enthalpy[cell] += joules;
  air.ledger.heat += joules;
  settleAir(rules, air);
}

/** What the air holds now less what it began with and what crossed its boundary. */
function imbalance(air: Air, start: ReturnType<typeof airTotals>) {
  const now = airTotals(air);
  const { ledger } = air;
  let mass = 0;
  for (let s = 0; s < now.masses.length; s++) {
    mass = Math.max(
      mass,
      Math.abs(now.masses[s] - start.masses[s] - ledger.boundary[s] - ledger.deposited[s]),
    );
  }
  const energy =
    now.enthalpy -
    start.enthalpy -
    ledger.boundaryEnthalpy -
    ledger.heat -
    ledger.depositedEnthalpy;
  return { mass, energy };
}

/** m, the height of the centre of the heat above the atmosphere's. */
function heatCentre(air: Air): number {
  let sum = 0;
  let weight = 0;
  for (let z = 0; z < air.nz; z++) {
    for (let y = 0; y < air.ny; y++) {
      for (let x = 0; x < air.nx; x++) {
        const c = cellOf(air, x, y, z);
        const excess = Math.max(0, air.temperature[c] - 293.15);
        sum += excess * (y + 0.5) * air.cellSize;
        weight += excess;
      }
    }
  }
  return weight > 0 ? sum / weight : 0;
}

describe('air grid', () => {
  it('still air at the atmosphere’s state stays still', () => {
    const air = room();
    for (let i = 0; i < 30; i++) stepAir(rules, air, DT);
    for (const field of [air.u, air.v, air.w]) {
      for (const value of field) expect(Math.abs(value)).toBeLessThan(1e-9);
    }
    expect(air.temperature[0]).toBeCloseTo(293.15, 6);
  });

  it('hot air in a closed box rises, and the box keeps every kg and J', () => {
    const air = room({ open: { sides: false, top: false } });
    const start = airTotals(air);
    heat(air, cellOf(air, 3, 0, 3), 2e4);
    const before = heatCentre(air);
    for (let i = 0; i < 60; i++) stepAir(rules, air, DT);
    expect(heatCentre(air)).toBeGreaterThan(before + 0.5);
    const { mass, energy } = imbalance(air, start);
    expect(mass).toBeLessThan(1e-12);
    expect(Math.abs(energy)).toBeLessThan(1e-6);
  });

  it('a heated closed box holds its air and its pressure rises', () => {
    const air = room({ open: { sides: false, top: false } });
    const mass = airTotals(air).masses[oxygen.index];
    for (let c = 0; c < air.cells; c++) air.enthalpy[c] += 1e3;
    air.ledger.heat += 1e3 * air.cells;
    settleAir(rules, air);
    for (let i = 0; i < 10; i++) stepAir(rules, air, DT);
    expect(airTotals(air).masses[oxygen.index]).toBeCloseTo(mass, 12);
    expect(air.cellPressure[0]).toBeGreaterThan(101325 * 1.01);
  });

  it('in the open, hot air leaves through the top and fresh air comes in; the books close', () => {
    const air = room();
    const start = airTotals(air);
    const source = cellOf(air, 3, 0, 3);
    // The plume reaches the top in about 4 s
    for (let i = 0; i < 150; i++) {
      // A 2 kW heater in the bottom cell
      air.enthalpy[source] += 2000 * DT;
      air.ledger.heat += 2000 * DT;
      stepAir(rules, air, DT);
    }
    const top = cellOf(air, 3, air.ny - 1, 3);
    expect(air.temperature[top]).toBeGreaterThan(305);
    // Rising over the heater 1 m up at the order of a fire plume's centreline speed,
    // 1.0·Q^(1/3)·z^(-1/3) m/s with Q in kW (Heskestad): 1.26 m/s
    const rising = air.v[3 + air.nx * (4 + (air.ny + 1) * 3)];
    expect(rising).toBeGreaterThan(0.6);
    expect(rising).toBeLessThan(2.5);
    expect(air.ledger.boundaryEnthalpy).toBeLessThan(0);
    const { mass, energy } = imbalance(air, start);
    expect(mass).toBeLessThan(1e-9);
    expect(Math.abs(energy) / (2000 * 150 * DT)).toBeLessThan(1e-9);
  });

  it('wind blows smoke downwind', () => {
    const air = room({ wind: [1, 0, 0] });
    for (let i = 0; i < 10; i++) stepAir(rules, air, DT);
    expect(air.u[2 + (air.nx + 1) * (3 + air.ny * 3)]).toBeCloseTo(1, 3);
    const cells = air.cells;
    air.masses[smoke.index * cells + cellOf(air, 1, 3, 3)] += 1e-3;
    air.ledger.deposited[smoke.index] += 1e-3;
    for (let i = 0; i < 10; i++) stepAir(rules, air, DT);
    const upwind = air.masses[smoke.index * cells + cellOf(air, 0, 3, 3)];
    const downwind = air.masses[smoke.index * cells + cellOf(air, 3, 3, 3)];
    expect(downwind).toBeGreaterThan(10 * upwind);
  });

  it('vapour past saturation condenses out of a cell, booked', () => {
    const air = room({ open: { sides: false, top: false } });
    const start = airTotals(air);
    const cell = cellOf(air, 2, 2, 2);
    const mass = 0.01;
    air.masses[water.index * air.cells + cell] += mass;
    air.enthalpy[cell] += mass * phaseEnthalpy(water, water.gas, 293.15);
    air.ledger.deposited[water.index] += mass;
    air.ledger.depositedEnthalpy += mass * phaseEnthalpy(water, water.gas, 293.15);
    settleAir(rules, air);
    expect(air.condensed[water.index * air.cells + cell]).toBeGreaterThan(0);
    const { mass: dm, energy } = imbalance(air, start);
    expect(dm).toBeLessThan(1e-12);
    expect(Math.abs(energy)).toBeLessThan(1e-6);
  });
});

describe('air and bodies', () => {
  it('a body samples the cells it is in, and what it gives and takes lands in them', () => {
    const air = room({ open: { sides: false, top: false } });
    const start = airTotals(air);
    const box = {
      center: [0.75, 0.5, 0.75] as [number, number, number],
      size: [0.5, 0.5, 0.5] as [number, number, number],
    };
    const medium = sampleAir(rules, air, box, createMedium(rules.substances.length));
    expect(medium.temperature).toBeCloseTo(293.15, 6);
    expect(medium.oxygen).toBeCloseTo(0.21 * (1 - medium.vapor[water.index] / 101325), 4);
    expect(medium.supply![oxygen.index]).toBeGreaterThan(0);

    const body = createBody(rules, {
      parts: [{ substance: 'iron', mass: 1 }],
      temperature: 293.15,
    });
    body.exchange.heat = 500;
    body.effluent.gas[smoke.index] = 1e-4;
    body.effluent.gasEnthalpy = 1e-4 * phaseEnthalpy(smoke, smoke.gas, 600);
    body.exchange.intake[oxygen.index] = 2e-4;
    body.exchange.intakeEnthalpy = 2e-4 * phaseEnthalpy(oxygen, oxygen.gas, 293.15);
    depositIntoAir(air, box, body);
    expect(body.exchange.heat).toBe(0);
    expect(body.effluent.gas[smoke.index]).toBe(0);
    const after = sampleAir(rules, air, box, createMedium(rules.substances.length));
    expect(after.temperature).toBeGreaterThan(293.15);
    expect(after.oxygen).toBeLessThan(medium.oxygen);
    const { mass, energy } = imbalance(air, start);
    expect(mass).toBeLessThan(1e-15);
    expect(Math.abs(energy)).toBeLessThan(1e-6);
  });
});
