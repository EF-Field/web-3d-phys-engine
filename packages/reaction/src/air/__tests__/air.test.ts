import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../../content/standard';
import { createBody } from '../../core/body';
import { createAir as createMedium } from '../../core/medium';
import { compileRules } from '../../core/rules';
import { phaseEnthalpy } from '../../core/substance';
import { airTotals, cellOf, createAirGrid, settleAir, type Air, type AirProps } from '../air';
import { depositIntoAir, drainFallen, sampleAir } from '../coupling';
import { createGrid } from '../../solver/grid';
import { createSurface } from '../../surface/surface';
import { buoyancy, stepAir } from '../step';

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
      Math.abs(
        now.masses[s] -
          start.masses[s] -
          ledger.boundary[s] -
          ledger.deposited[s] +
          ledger.fallen[s],
      ),
    );
  }
  const energy =
    now.enthalpy -
    start.enthalpy -
    ledger.boundaryEnthalpy -
    ledger.heat -
    ledger.depositedEnthalpy +
    ledger.fallenEnthalpy;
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

/** The cells of a block in the grid's middle emptied to `share` of what they held. */
function emptied(air: Air, share: number): Air {
  for (let z = 1; z < 5; z++) {
    for (let y = 1; y < 5; y++) {
      for (let x = 1; x < 5; x++) {
        const c = cellOf(air, x, y, z);
        for (const s of air.gases) {
          air.masses[s * air.cells + c] *= share;
          air.condensed[s * air.cells + c] *= share;
        }
        air.enthalpy[c] *= share;
        air.condensedEnthalpy[c] *= share;
      }
    }
  }
  settleAir(rules, air);
  return air;
}

describe('air grid', () => {
  it('lifts thin air by no more than the air it has to move out of its way allows', () => {
    // A parcel barely lighter than the air around it: g·Δρ/ρ
    expect(buoyancy(1.2, 1.199) / ((9.80665 * 0.001) / 1.2)).toBeCloseTo(1, 2);
    expect(buoyancy(1.2, 1e-30)).toBeCloseTo(3 * 9.80665, 1);
    expect(buoyancy(1.2, 1.2)).toBe(0);
    expect(buoyancy(1.2, 1e6)).toBeCloseTo(-1.5 * 9.80665, 1);
  });

  it('fills a place blown empty again without making air or a gale', () => {
    const air = emptied(room({ open: { sides: true, top: true } }), 1e-18);
    const whole = air.cells * 1.2 * air.cellSize ** 3;
    for (let i = 0; i < 60; i++) {
      stepAir(rules, air, DT);
      let fastest = 0;
      for (const field of [air.u, air.v, air.w]) {
        for (const value of field) fastest = Math.max(fastest, Math.abs(value));
      }
      expect(fastest).toBeLessThan(60);
      const held = airTotals(air).masses.reduce((sum, mass) => sum + mass, 0);
      expect(held).toBeLessThan(1.05 * whole);
    }
    for (const density of air.density) expect(density / 1.19).toBeCloseTo(1, 1);
  });

  it('conducts no more heat out of an all but empty cell than it holds', () => {
    // Heat poured into one cell blows it all but empty, and what is left of it very hot
    const air = room({ open: { sides: true, top: true } });
    const c = cellOf(air, 3, 0, 3);
    for (let i = 0; i < 12; i++) {
      heat(air, c, 8e4);
      stepAir(rules, air, DT);
      for (const temperature of air.temperature) expect(temperature).toBeGreaterThan(250);
    }
  });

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

describe('fog', () => {
  it('steam into cold air fogs, the fog drifts, falls and dries off in unsaturated air', () => {
    const air = room({ settlingSpeed: 0.05 });
    const start = airTotals(air);
    const cell = cellOf(air, 3, 4, 3);
    const mass = 0.01;
    air.masses[water.index * air.cells + cell] += mass;
    const steam = mass * phaseEnthalpy(water, water.gas, 373.15);
    air.enthalpy[cell] += steam;
    air.ledger.deposited[water.index] += mass;
    air.ledger.depositedEnthalpy += steam;
    settleAir(rules, air);
    const fog = () => {
      let sum = 0;
      for (let c = 0; c < air.cells; c++) sum += air.condensed[water.index * air.cells + c];
      return sum;
    };
    const formed = fog();
    // The cell's 19 J/K of air heats to about 94 °C, where 9.3 g of the 10 stay vapour
    expect(formed).toBeGreaterThan(5e-4);
    expect(formed).toBeLessThan(1e-3);
    // The cell sits near saturation; what it gave up is what saturation could not hold
    for (let i = 0; i < 300; i++) stepAir(rules, air, DT);
    // Mixing into the half-saturated air around dries most of it
    expect(fog()).toBeLessThan(0.5 * formed);
    const { mass: dm, energy } = imbalance(air, start);
    expect(dm).toBeLessThan(1e-12);
    expect(Math.abs(energy)).toBeLessThan(1e-6);
  });

  it('droplets in saturated still air fall to the ground', () => {
    const air = room({ open: { sides: false, top: false }, settlingSpeed: 0.5, diffusivity: 0 });
    const start = airTotals(air);
    const cell = cellOf(air, 2, 6, 2);
    // Droplets at the air's temperature in air already saturated around them
    for (let c = 0; c < air.cells; c++) {
      air.masses[water.index * air.cells + c] *= 2;
    }
    settleAir(rules, air);
    air.ledger.deposited[water.index] +=
      airTotals(air).masses[water.index] - start.masses[water.index];
    air.ledger.depositedEnthalpy += airTotals(air).enthalpy - start.enthalpy;
    expect(air.condensed[water.index * air.cells + cell]).toBeGreaterThan(0);
    for (let i = 0; i < 120; i++) stepAir(rules, air, DT);
    expect(air.ledger.fallen[water.index]).toBeGreaterThan(0);
    // The ground under the room takes what fell
    const ground = createSurface(rules, {
      grid: createGrid(air.nx, air.nz, air.cellSize),
      substance: 'water',
      ground: { substance: 'stone', depth: 0.1, temperature: 293.15 },
      flow: { gravity: 9.81, viscosity: 1e-6, roughness: 0.01 },
    });
    const fallen = air.ledger.fallen[water.index];
    const fallenEnthalpy = air.ledger.fallenEnthalpy;
    expect(drainFallen(air, ground, [0, 0, 0])).toBeCloseTo(fallen, 12);
    expect(ground.ledger.massIn).toBeCloseTo(fallen, 12);
    expect(ground.ledger.inflow).toBeCloseTo(fallenEnthalpy, 6);
    expect(air.condensed[water.index * air.cells + cell]).toBeLessThan(1e-6);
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

describe("a cell far above the atmosphere's pressure", () => {
  it('gives out in one step what brings it to that pressure, and no more', () => {
    for (const joules of [2e3, 2e4, 2e5]) {
      const air = room();
      const cell = cellOf(air, 3, 3, 3);
      heat(air, cell, joules);
      const hot = air.temperature[cell];
      stepAir(rules, air, 1 / 60);
      expect(air.cellPressure[cell] / air.reservoir.pressure).toBeGreaterThan(0.95);
      expect(air.cellPressure[cell] / air.reservoir.pressure).toBeLessThan(1.05);
      // What stays is the hot gas it held, not the cold air an emptied cell draws back in
      expect(air.temperature[cell]).toBeGreaterThan(0.8 * hot);
    }
  });
});
