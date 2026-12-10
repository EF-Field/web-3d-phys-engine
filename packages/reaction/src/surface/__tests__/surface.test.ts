import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../../content/standard';
import { createAir, type Medium } from '../../core/medium';
import { compileRules } from '../../core/rules';
import { vaporPressure } from '../../core/vapor';
import { cellCount, cellIndex, createGrid, type Grid } from '../../solver/grid';
import { stepSurface, surfaceStableStep } from '../step';
import {
  createSurface,
  energyReceived,
  liquidVolume,
  pourOnto,
  settleSurface,
  solidVolume,
  totalEnergy,
  totalMass,
  type Surface,
} from '../surface';

// The standard table has no ground material yet: granite, handbook values
const rules = compileRules({
  ...STANDARD_CONTENT,
  substances: [
    ...STANDARD_CONTENT.substances,
    {
      id: 'stone',
      thermo: { heatCapacity: { solid: 790 } },
      transport: { conductivity: { solid: 2.8 } },
      surface: { emissivity: 0.9 },
      mechanics: { density: { solid: 2700 } },
    },
  ],
});
const water = rules.substance('water');
// Water at 20 °C; the bed's roughness is an order of magnitude, not a measured value
const FLOW = { gravity: 9.81, viscosity: 1e-6, roughness: 0.01 };
const MELT = 273.15;

function air(overrides: Partial<Medium> = {}): Medium {
  return { ...createAir(rules.substances.length), ...overrides };
}

/** Air that neither dries nor wets a surface at `temperature`. */
function saturatedAir(temperature: number): Medium {
  const medium = air({ temperature, surroundings: temperature });
  medium.vapor[water.index] = vaporPressure(water, temperature, medium.pressure);
  return medium;
}

function surfaceOn(grid: Grid, groundTemperature: number, terrain?: Float64Array): Surface {
  return createSurface(rules, {
    grid,
    substance: 'water',
    terrain,
    ground: { substance: 'stone', depth: 0.1, temperature: groundTemperature },
    flow: FLOW,
  });
}

function level(surface: Surface, cell: number): number {
  const area = surface.grid.cellSize ** 2;
  return surface.terrain[cell] + (liquidVolume(surface, cell) + solidVolume(surface, cell)) / area;
}

interface Books {
  mass: number;
  energy: number;
  received: number;
  massReceived: number;
}

function books(surface: Surface): Books {
  return {
    mass: totalMass(surface),
    energy: totalEnergy(surface),
    received: energyReceived(surface),
    massReceived: surface.ledger.massIn - surface.ledger.massOut,
  };
}

/** Mass and energy now against `before` and what the ledger says crossed the boundary since. */
function expectBalanced(surface: Surface, before: Books): void {
  const now = books(surface);
  const energyError = now.energy - before.energy - (now.received - before.received);
  expect(Math.abs(energyError)).toBeLessThan(1e-10 * Math.abs(now.energy));
  const massError = now.mass - before.mass - (now.massReceived - before.massReceived);
  expect(Math.abs(massError)).toBeLessThan(1e-12 * Math.max(before.mass, now.mass, 1e-3));
}

describe('surface layer', () => {
  it('derives temperature and the ice / liquid split from enthalpy', () => {
    const grid = createGrid(3, 1, 0.1);
    const surface = surfaceOn(grid, 293.15);
    pourOnto(surface, 0, 0.02, 283.15);
    pourOnto(surface, 1, 0.02, 263.15);
    settleSurface(rules, surface);
    expect(surface.temperature[0]).toBeCloseTo(283.15, 9);
    expect(surface.liquid[0]).toBeCloseTo(0.02, 12);
    expect(surface.solid[0]).toBe(0);
    expect(surface.temperature[1]).toBeCloseTo(263.15, 9);
    expect(surface.solid[1]).toBeCloseTo(0.02, 12);
    expect(surface.temperature[2]).toBeNaN();
    expect(surface.coverage[0]).toBe(1);

    // Half the latent heat on top of ice at the melting point: half of it is liquid
    surface.enthalpy[1] += 0.02 * (2100 * 10 + 0.5 * 3.34e5);
    settleSurface(rules, surface);
    expect(surface.temperature[1]).toBe(MELT);
    expect(surface.liquid[1]).toBeCloseTo(0.01, 9);
    expect(surface.solid[1]).toBeCloseTo(0.01, 9);
    expect(surface.heatCapacity[1]).toBe(Infinity);
  });

  it('levels a mound of water and keeps its mass and energy', () => {
    const grid = createGrid(6, 6, 0.1);
    const surface = surfaceOn(grid, 293.15);
    const medium = saturatedAir(293.15);
    for (let i = 0; i < cellCount(grid); i++) pourOnto(surface, i, 0.05, 293.15);
    pourOnto(surface, cellIndex(grid, 1, 4), 0.6, 293.15);
    settleSurface(rules, surface);
    const before = books(surface);
    const mass0 = before.mass;
    expect(level(surface, cellIndex(grid, 1, 4))).toBeGreaterThan(0.06);

    for (let i = 0; i < 600; i++) stepSurface(rules, surface, medium, 1);
    expect(Math.abs(totalMass(surface) - mass0)).toBeLessThan(1e-12);
    expectBalanced(surface, before);
    let low = Infinity;
    let high = -Infinity;
    for (let i = 0; i < cellCount(grid); i++) {
      low = Math.min(low, level(surface, i));
      high = Math.max(high, level(surface, i));
    }
    expect(high - low).toBeLessThan(1e-5);
    expect(low).toBeCloseTo(mass0 / 1000 / (36 * 0.01), 5);
  });

  it('runs downhill, and carries its heat with it', () => {
    const grid = createGrid(10, 3, 0.1);
    const terrain = new Float64Array(cellCount(grid));
    for (let y = 0; y < grid.height; y++) {
      for (let x = 0; x < grid.width; x++) terrain[cellIndex(grid, x, y)] = 0.03 * (9 - x);
    }
    const surface = surfaceOn(grid, 293.15, terrain);
    const medium = saturatedAir(293.15);
    for (let y = 0; y < grid.height; y++) pourOnto(surface, cellIndex(grid, 0, y), 0.4, 333.15);
    settleSurface(rules, surface);
    const before = books(surface);
    const mass0 = before.mass;

    for (let i = 0; i < 60; i++) stepSurface(rules, surface, medium, 0.5);
    let low = 0;
    for (let y = 0; y < grid.height; y++) {
      for (let x = 8; x < grid.width; x++) low += surface.mass[cellIndex(grid, x, y)];
    }
    expect(low / mass0).toBeGreaterThan(0.9);
    // What stays on the slope is the film the surface holds
    const top = cellIndex(grid, 0, 1);
    expect(liquidVolume(surface, top) / 0.01).toBeLessThan(3 * rules.content.filmThickness);
    // The pool arrived warm: warmer than the ground it lies on and the air
    expect(surface.temperature[cellIndex(grid, 9, 1)]).toBeGreaterThan(300);
    expectBalanced(surface, before);
  });

  it('dries a thin film in dry air, the ground paying for the vapour', () => {
    const grid = createGrid(4, 4, 0.1);
    const surface = surfaceOn(grid, 303.15);
    const medium = air({ temperature: 303.15, surroundings: 303.15, speed: 4 });
    for (let i = 0; i < cellCount(grid); i++) pourOnto(surface, i, 0.5e-3, 303.15);
    settleSurface(rules, surface);
    const before = books(surface);
    const mass0 = before.mass;
    const ground0 = surface.groundTemperature[5];
    const massOut0 = surface.ledger.massOut;

    let cooled = false;
    let previous = mass0;
    for (let i = 0; i < 4000 && totalMass(surface) > 0; i++) {
      stepSurface(rules, surface, medium, 5);
      const now = totalMass(surface);
      expect(now).toBeLessThanOrEqual(previous);
      previous = now;
      // Evaporation cools the film below the air and the ground
      if (surface.temperature[5] < 302.5) cooled = true;
    }
    expect(cooled).toBe(true);
    expect(totalMass(surface)).toBe(0);
    for (let i = 0; i < cellCount(grid); i++) {
      expect(surface.enthalpy[i]).toBe(0);
      expect(surface.temperature[i]).toBeNaN();
    }
    expect(surface.ledger.massOut - massOut0).toBeCloseTo(mass0, 12);
    expect(surface.exchange.vapor).toBeCloseTo(mass0, 12);
    expect(surface.groundTemperature[5]).toBeLessThan(ground0);
    expectBalanced(surface, before);
  });

  it('evaporates faster in wind and not at all in saturated air', () => {
    const grid = createGrid(2, 2, 0.1);
    const lost = (medium: Medium): number => {
      const surface = surfaceOn(grid, 293.15);
      for (let i = 0; i < 4; i++) pourOnto(surface, i, 0.02, 293.15);
      for (let i = 0; i < 60; i++) stepSurface(rules, surface, medium, 1);
      return surface.ledger.massOut;
    };
    const still = lost(air());
    expect(still).toBeGreaterThan(0);
    expect(lost(air({ speed: 5 }))).toBeGreaterThan(2 * still);
    expect(lost(saturatedAir(293.15))).toBeLessThan(1e-6 * still);
  });

  it('freezes a layer on cold ground, from liquid through the plateau to ice', () => {
    const grid = createGrid(4, 4, 0.1);
    const surface = surfaceOn(grid, 243.15);
    const medium = saturatedAir(268.15);
    for (let i = 0; i < cellCount(grid); i++) pourOnto(surface, i, 0.02, 278.15);
    settleSurface(rules, surface);
    const before = books(surface);
    const mass0 = before.mass;
    const ground0 = surface.groundTemperature[5];

    let plateau = 0;
    let frozenAt = -1;
    for (let second = 0; second < 3600 && frozenAt < 0; second++) {
      stepSurface(rules, surface, medium, 1);
      if (surface.solid[5] > 0 && surface.liquid[5] > 0) {
        plateau++;
        expect(surface.temperature[5]).toBe(MELT);
      }
      if (surface.liquid[5] === 0) frozenAt = second;
    }
    expect(plateau).toBeGreaterThan(10);
    expect(frozenAt).toBeGreaterThan(0);
    for (let i = 0; i < 300; i++) stepSurface(rules, surface, medium, 1);
    for (let i = 0; i < cellCount(grid); i++) {
      expect(surface.liquid[i]).toBe(0);
      expect(surface.solid[i]).toBeGreaterThan(0.0199);
      expect(surface.temperature[i]).toBeLessThan(MELT);
    }
    expect(surface.groundTemperature[5]).toBeGreaterThan(ground0);
    expect(surface.ledger.ground).toBeLessThan(0);
    expectBalanced(surface, before);
  });

  it('keeps ice where it froze while liquid flows around it', () => {
    const grid = createGrid(7, 1, 0.1);
    const surface = surfaceOn(grid, 272.15);
    const medium = saturatedAir(272.15);
    const block = cellIndex(grid, 3, 0);
    pourOnto(surface, block, 0.3, 253.15);
    pourOnto(surface, 0, 0.2, MELT + 0.5);
    settleSurface(rules, surface);
    const before = books(surface);
    const mass0 = before.mass;

    for (let i = 0; i < 20; i++) stepSurface(rules, surface, medium, 0.5);
    // The ice is a wall 3 cm high: the water spreads up to it and not past it
    expect(surface.solid[block]).toBeGreaterThan(0.3);
    expect(surface.mass[1] + surface.mass[2]).toBeGreaterThan(0.1);
    expect(surface.mass[4] + surface.mass[5] + surface.mass[6]).toBeLessThan(1e-9);
    expectBalanced(surface, before);
  });

  it('melts ice under warm air into water that spreads', () => {
    const grid = createGrid(3, 3, 0.1);
    const surface = surfaceOn(grid, 293.15);
    const medium = saturatedAir(293.15);
    const block = cellIndex(grid, 1, 1);
    pourOnto(surface, block, 0.05, 268.15);
    settleSurface(rules, surface);
    const before = books(surface);
    const mass0 = before.mass;
    for (let i = 0; i < 1200 && surface.solid[block] > 0; i++) {
      stepSurface(rules, surface, medium, 5);
    }
    expect(surface.solid[block]).toBe(0);
    expect(surface.mass[cellIndex(grid, 0, 0)]).toBeGreaterThan(0);
    expectBalanced(surface, before);
  });

  it('conducts heat between cells of the layer and of the ground', () => {
    const grid = createGrid(8, 1, 0.1);
    const surface = surfaceOn(grid, 283.15);
    // Level water under still air at the mean temperature: conduction is what closes the gap
    const medium = saturatedAir(283.15);
    for (let i = 0; i < 8; i++) pourOnto(surface, i, 0.2, i < 4 ? 293.15 : 273.65);
    settleSurface(rules, surface);
    const before = books(surface);
    const mass0 = before.mass;
    const gap0 = surface.temperature[0] - surface.temperature[7];
    for (let i = 0; i < 600; i++) stepSurface(rules, surface, medium, 10);
    const gap = surface.temperature[0] - surface.temperature[7];
    expect(gap).toBeLessThan(0.5 * gap0);
    expect(gap).toBeGreaterThan(0);
    expectBalanced(surface, before);
  });

  it('wets cold ground with dew, no more than the medium has to give', () => {
    const grid = createGrid(3, 3, 0.1);
    const medium = saturatedAir(298.15);

    const open = surfaceOn(grid, 278.15);
    const before = books(open);
    for (let i = 0; i < 120; i++) stepSurface(rules, open, medium, 1);
    expect(totalMass(open)).toBeGreaterThan(0);
    expect(open.liquid[4]).toBeGreaterThan(0);
    // The vapour's latent heat warmed the ground
    expect(open.groundTemperature[4]).toBeGreaterThan(278.15);
    expectBalanced(open, before);

    const frost = surfaceOn(grid, 258.15);
    for (let i = 0; i < 30; i++) stepSurface(rules, frost, medium, 1);
    expect(frost.solid[4]).toBeGreaterThan(0);
    expect(frost.liquid[4]).toBe(0);

    const closed = surfaceOn(grid, 278.15);
    const supply = new Float64Array(rules.substances.length);
    supply[water.index] = 0.25 * totalMass(open);
    for (let i = 0; i < 120; i++) stepSurface(rules, closed, { ...medium, supply }, 1);
    expect(closed.exchange.intake).toBeCloseTo(supply[water.index], 12);
    expect(totalMass(closed)).toBeCloseTo(supply[water.index], 12);
  });

  it('boils off what a hot ground heats past the boiling point', () => {
    const grid = createGrid(2, 2, 0.1);
    const surface = surfaceOn(grid, 600);
    const medium = air();
    for (let i = 0; i < 4; i++) pourOnto(surface, i, 0.01, 293.15);
    settleSurface(rules, surface);
    const before = books(surface);
    const mass0 = before.mass;
    for (let i = 0; i < 3000 && totalMass(surface) > 0; i++) {
      stepSurface(rules, surface, medium, 0.5);
      for (let c = 0; c < 4; c++) {
        if (surface.mass[c] > 0) expect(surface.temperature[c]).toBeLessThanOrEqual(373.15);
      }
    }
    expect(totalMass(surface)).toBe(0);
    expect(surface.exchange.vapor).toBeCloseTo(mass0, 12);
    expectBalanced(surface, before);
  });

  it('balances its books with everything happening at once, at any step length', () => {
    const grid = createGrid(9, 7, 0.1);
    const terrain = new Float64Array(cellCount(grid));
    for (let i = 0; i < terrain.length; i++) terrain[i] = 0.01 * (1 + Math.sin(i * 1.3));
    const run = (dt: number, seconds: number): Surface => {
      const surface = surfaceOn(grid, 268.15, terrain);
      const medium = air({ temperature: 288.15, surroundings: 280, speed: 3 });
      medium.vapor[water.index] = 600;
      pourOnto(surface, cellIndex(grid, 1, 1), 1.5, 353.15);
      pourOnto(surface, cellIndex(grid, 7, 5), 0.8, 255);
      pourOnto(surface, cellIndex(grid, 4, 3), 0.3, 274);
      settleSurface(rules, surface);
      const before = books(surface);
      for (let t = 0; t < seconds; t += dt) {
        const steps = stepSurface(rules, surface, medium, dt);
        expect(steps).toBeGreaterThanOrEqual(1);
        expect(surfaceStableStep(rules, surface, medium)).toBeGreaterThan(0);
        for (let i = 0; i < cellCount(grid); i++) {
          expect(surface.mass[i]).toBeGreaterThanOrEqual(0);
          if (surface.mass[i] > 0) {
            expect(surface.temperature[i]).toBeGreaterThan(240);
            expect(surface.temperature[i]).toBeLessThan(360);
          }
        }
      }
      expectBalanced(surface, before);
      return surface;
    };
    const fine = run(1 / 60, 20);
    const coarse = run(5, 20);
    // The sub-steps follow the stability bound, not the caller's step: both runs tell one story
    expect(totalMass(coarse)).toBeCloseTo(totalMass(fine), 3);
    expect(totalEnergy(coarse) / totalEnergy(fine)).toBeCloseTo(1, 4);
  });
});
