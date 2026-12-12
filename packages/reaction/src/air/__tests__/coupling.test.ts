import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../../content/standard';
import { createBody } from '../../core/body';
import { bodyBox, type Vec3 } from '../../core/geometry';
import { createAir as createMedium } from '../../core/medium';
import { compileRules } from '../../core/rules';
import { stepBody } from '../../core/step';
import { airTotals, createAirGrid, setAtmosphere, type Air } from '../air';
import { depositIntoAir, giveToAir, sampleAir } from '../coupling';
import { advanceAir } from '../step';

const rules = compileRules(STANDARD_CONTENT);
const water = rules.substance('water');

function room(): Air {
  return createAirGrid(rules, {
    size: [5, 8, 5],
    cellSize: 0.25,
    open: { sides: false, top: false },
    atmosphere: {
      temperature: 293.15,
      pressure: 101325,
      composition: { nitrogen: 0.79, oxygen: 0.21 },
      humidity: { water: 0.3 },
    },
  });
}

describe('bodies and the ground in the air', () => {
  it('a hot body warms the air over it, and a body up there more than one beside it', () => {
    const air = room();
    const stone = (mass: number, temperature: number) =>
      createBody(rules, { parts: [{ substance: 'stone', mass }], temperature });
    const hot = stone(2, 900);
    const above = stone(0.01, 293.15);
    const beside = stone(0.01, 293.15);
    const bases: [typeof hot, Vec3][] = [
      [hot, [0.625, 0, 0.625]],
      [above, [0.625, 1, 0.625]],
      [beside, [0.125, 0, 0.125]],
    ];
    const medium = createMedium(rules.substances.length);
    const start = airTotals(air).enthalpy + hot.enthalpy + above.enthalpy + beside.enthalpy;
    let radiated = 0;
    const dt = 0.1;
    for (let i = 0; i < 600; i++) {
      for (const [body, base] of bases) {
        const box = bodyBox(body, base);
        const before = body.ledger.radiation;
        stepBody(rules, body, sampleAir(rules, air, box, medium), [], dt);
        radiated += body.ledger.radiation - before;
        depositIntoAir(air, box, body);
      }
      advanceAir(rules, air, dt);
    }
    const up = sampleAir(rules, air, bodyBox(above, [0.625, 1, 0.625]), medium).temperature;
    const down = sampleAir(rules, air, bodyBox(beside, [0.125, 0, 0.125]), medium).temperature;
    expect(up).toBeGreaterThan(down + 2);
    expect(above.temperature).toBeGreaterThan(293.15 + 0.2);
    expect(above.temperature - 293.15).toBeGreaterThan(2 * (beside.temperature - 293.15));
    // The room is closed: what the bodies lost is in the air, but for what they radiated to
    // the surroundings beyond it
    const end = airTotals(air).enthalpy + hot.enthalpy + above.enthalpy + beside.enthalpy;
    expect(end - radiated).toBeCloseTo(start, 3);
  });

  it('what a surface gives the air lands in the cells over it, and it takes no more than they hold', () => {
    const air = room();
    const start = airTotals(air);
    const floor = { center: [0.625, 0.0005, 0.625] as Vec3, size: [1.25, 0.001, 1.25] as Vec3 };
    expect(giveToAir(air, floor, water.index, 1e-3, 2500)).toBeCloseTo(1e-3, 12);
    let now = airTotals(air);
    expect(now.masses[water.index] - start.masses[water.index]).toBeCloseTo(1e-3, 12);
    expect(now.enthalpy - start.enthalpy).toBeCloseTo(2500, 6);
    // Only the lowest layer of cells changed
    let low = 0;
    for (let c = 0; c < air.cells; c++) {
      const y = Math.floor(c / air.nx) % air.ny;
      if (y === 0) low += air.masses[water.index * air.cells + c];
    }
    const taken = giveToAir(air, floor, water.index, -1, 0);
    expect(-taken).toBeCloseTo(low, 12);
    now = airTotals(air);
    expect(air.ledger.unmet[water.index]).toBeCloseTo(1 - low, 9);
  });

  it('an open grid comes to the atmosphere it is given', () => {
    const air = createAirGrid(rules, {
      size: [4, 4, 4],
      cellSize: 0.25,
      wind: [1, 0, 0],
      atmosphere: {
        temperature: 293.15,
        pressure: 101325,
        composition: { nitrogen: 0.79, oxygen: 0.21 },
        humidity: { water: 0.3 },
      },
    });
    setAtmosphere(rules, air, {
      temperature: 313.15,
      pressure: 101325,
      composition: { nitrogen: 0.79, oxygen: 0.21 },
      humidity: { water: 0.3 },
    });
    for (let i = 0; i < 300; i++) advanceAir(rules, air, 0.1);
    for (let c = 0; c < air.cells; c++) expect(air.temperature[c]).toBeGreaterThan(311);
  });
});
