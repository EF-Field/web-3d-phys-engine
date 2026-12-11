import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../../content/standard';
import { createBody, type Body } from '../../core/body';
import { bodyBox } from '../../core/geometry';
import { createAir } from '../../core/medium';
import { compileRules } from '../../core/rules';
import { stepBody } from '../../core/step';
import { createGrid } from '../../solver/grid';
import { createGasVolume, sampleGas, settleGas } from '../../core/gas';
import { footprint, restOn, settleWithAir, shedOnto, standIn } from '../coupling';
import { stepSurface } from '../step';
import {
  createSurface,
  energyReceived,
  pourOnto,
  settleSurface,
  totalEnergy,
  totalMass,
  type Surface,
} from '../surface';

const rules = compileRules(STANDARD_CONTENT);
const water = rules.substance('water').index;
const wood = rules.substance('wood').index;
const FLOW = { gravity: 9.81, viscosity: 1e-6, roughness: 0.01 };
const ORIGIN = [0, 0, 0] as const;
const air = () => createAir(rules.substances.length);

function ground(width: number, height: number, terrain?: Float64Array): Surface {
  return createSurface(rules, {
    grid: createGrid(width, height, 0.01),
    substance: 'water',
    terrain,
    ground: { substance: 'stone', depth: 0.05, temperature: 293.15 },
    flow: FLOW,
  });
}

function flood(surface: Surface, depth: number, temperature: number): void {
  for (let i = 0; i < surface.mass.length; i++) {
    pourOnto(surface, i, 1000 * depth * surface.grid.cellSize ** 2, temperature);
  }
  settleSurface(rules, surface);
}

const leaf = (temperature = 293.15): Body =>
  createBody(rules, { parts: [{ substance: 'wood', mass: 1e-3 }], temperature, area: 5e-3 });

describe('a body and the ground under it', () => {
  it('covers the cells under its box, by area', () => {
    const surface = ground(10, 10);
    const under = footprint(surface, ORIGIN, {
      center: [0.05, 0.01, 0.05],
      size: [0.03, 0.02, 0.02],
    });
    expect(under.area).toBeCloseTo(6e-4, 12);
    // From x = 3.5 to 6.5 cm: two half cells and two whole ones, on two rows
    expect(under.cells.length).toBe(8);
    expect(Math.min(...under.areas)).toBeCloseTo(0.5e-4, 12);
    // Half off the grid's edge
    const edge = footprint(surface, ORIGIN, { center: [0, 0.01, 0.05], size: [0.02, 0.02, 0.02] });
    expect(edge.area).toBeCloseTo(2e-4, 12);
  });

  it('sheds its melt water onto the cells under it, energy and all', () => {
    const surface = ground(10, 10);
    const ice = createBody(rules, {
      parts: [{ substance: 'water', mass: 0.05 }],
      temperature: 268.15,
    });
    const base = [0.05, 0, 0.05] as const;
    const before = totalEnergy(surface);
    let landed = 0;
    let carried = 0;
    for (let i = 0; i < 400; i++) {
      stepBody(rules, ice, air(), [{ kind: 'bath', temperature: 600, conductance: 60 }], 0.25);
      const enthalpy = ice.effluent.liquidEnthalpy;
      const mass = shedOnto(surface, footprint(surface, ORIGIN, bodyBox(ice, [...base])), ice);
      if (mass > 0) carried += enthalpy;
      landed += mass;
    }
    expect(landed).toBeGreaterThan(0.01);
    expect(totalMass(surface)).toBeCloseTo(landed, 12);
    expect(totalEnergy(surface) - before).toBeCloseTo(carried, 6);
    expect(energyReceived(surface)).toBeCloseTo(carried, 6);
    expect(ice.effluent.liquid[water]).toBe(0);
  });

  it('is wetted and cooled by the water it lies in, and the books close', () => {
    const surface = ground(12, 12);
    flood(surface, 2e-3, 283.15);
    const body = leaf(450);
    const base: [number, number, number] = [0.06, 0, 0.06];
    const energy = totalEnergy(surface) + body.enthalpy;
    const mass = totalMass(surface) + body.mass;
    let soaked = 0;
    for (let i = 0; i < 120; i++) {
      const box = bodyBox(body, base);
      soaked += standIn(rules, surface, footprint(surface, ORIGIN, box), body, box, 0, 0.05).liquid;
      settleSurface(rules, surface);
    }
    expect(body.temperature).toBeLessThan(310);
    expect(soaked).toBeGreaterThan(1e-4);
    expect(body.masses[water]).toBeCloseTo(soaked, 12);
    expect(totalMass(surface) + body.mass).toBeCloseTo(mass, 12);
    expect(totalEnergy(surface) + body.enthalpy).toBeCloseTo(energy, 6);
  });

  it('leaves ice and warm water under it no colder or warmer than they could get', () => {
    // A thin frost on one row of cells, deep warm water on the next: the body stands on both
    const surface = ground(12, 12);
    const cell = surface.grid.cellSize ** 2;
    for (let i = 0; i < surface.mass.length; i++) {
      const frost = Math.floor(i / 12) % 2 === 0;
      pourOnto(surface, i, 1000 * (frost ? 2e-5 : 2e-3) * cell, frost ? 263.15 : 330);
    }
    settleSurface(rules, surface);
    const body = leaf(273.15);
    const box = bodyBox(body, [0.06, 0, 0.06]);
    const energy = totalEnergy(surface) + body.enthalpy;
    for (let i = 0; i < 20; i++) {
      standIn(rules, surface, footprint(surface, ORIGIN, box), body, box, 0, 0.05);
      settleSurface(rules, surface);
      for (let c = 0; c < surface.mass.length; c++) {
        if (!(surface.mass[c] > 0)) continue;
        expect(surface.temperature[c]).toBeGreaterThan(263);
        expect(surface.temperature[c]).toBeLessThan(331);
      }
    }
    expect(body.masses[water]).toBeGreaterThan(1e-5);
    expect(totalEnergy(surface) + body.enthalpy).toBeCloseTo(energy, 6);
  });

  it('is left alone by a dry floor, and by water it lies above', () => {
    const dry = ground(12, 12);
    const body = leaf(450);
    const box = bodyBox(body, [0.06, 0, 0.06]);
    expect(standIn(rules, dry, footprint(dry, ORIGIN, box), body, box, 0, 1).heat).toBe(0);
    const wet = ground(12, 12);
    flood(wet, 2e-3, 283.15);
    const raised = bodyBox(body, [0.06, 5e-3, 0.06]);
    expect(standIn(rules, wet, footprint(wet, ORIGIN, raised), body, raised, 5e-3, 1).heat).toBe(0);
  });

  it('a hot block warms the dry ground under it and nothing else, the books closed', () => {
    const surface = ground(12, 12);
    const block = createBody(rules, {
      parts: [{ substance: 'iron', mass: 0.2 }],
      temperature: 873.15,
    });
    const box = bodyBox(block, [0.06, 0, 0.06]);
    const under = footprint(surface, ORIGIN, box);
    const energy = totalEnergy(surface) + block.enthalpy;
    let given = 0;
    for (let i = 0; i < 600; i++) given -= restOn(rules, surface, under, block, 0, 0.1);
    settleSurface(rules, surface);
    expect(given).toBeGreaterThan(500);
    expect(block.temperature).toBeLessThan(873.15 - 5);
    expect(totalEnergy(surface) + block.enthalpy).toBeCloseTo(energy, 6);
    expect(surface.groundTemperature[under.cells[0]]).toBeGreaterThan(293.15 + 1);
    expect(surface.groundTemperature[0]).toBeCloseTo(293.15, 9);
    // Lifted off the ground it conducts nothing
    expect(restOn(rules, surface, under, block, 5e-3, 1)).toBe(0);
  });

  it('a wet floor dampens the air of a closed box, water and energy kept between the two', () => {
    const surface = ground(12, 12);
    flood(surface, 1e-3, 303.15);
    const gas = createGasVolume(rules, {
      volume: 0.05,
      temperature: 303.15,
      pressure: 101325,
      composition: { oxygen: 0.21, nitrogen: 0.79 },
      humidity: { water: 0.1 },
    });
    const medium = air();
    const mass = totalMass(surface) + gas.masses[water];
    const start = gas.masses[water];
    // The floor radiates to walls at the box's temperature; only that leaves the two
    const energy = () => totalEnergy(surface) + gas.enthalpy - surface.ledger.radiation;
    const before = energy();
    for (let i = 0; i < 600; i++) {
      sampleGas(rules, gas, medium);
      stepSurface(rules, surface, medium, 1);
      settleWithAir(surface, gas);
      settleGas(rules, gas);
    }
    expect(gas.masses[water]).toBeGreaterThan(2 * start);
    expect(totalMass(surface) + gas.masses[water] + gas.condensed[water]).toBeCloseTo(mass, 9);
    expect(energy() + gas.condensedEnthalpy).toBeCloseTo(before, 3);
  });

  it('melt water runs downhill and puts out the leaf burning there', () => {
    // A floor falling 2 cm over 30 cm, the leaf at the low end
    const width = 30;
    const terrain = new Float64Array(width * 8);
    for (let i = 0; i < terrain.length; i++) terrain[i] = 0.02 * (1 - (i % width) / (width - 1));
    const run = (water: number): Body => {
      const surface = ground(width, 8, terrain);
      const body = leaf();
      const base: [number, number, number] = [0.26, 0, 0.04];
      const lighter = [{ kind: 'bath' as const, temperature: 1300, conductance: 40 }];
      for (let i = 0; i < 2400; i++) {
        const t = i * 0.01;
        // Lit until it burns by itself; the water is let out at the top of the slope meanwhile
        stepBody(rules, body, air(), t < 3.5 ? lighter : [], 0.01);
        if (t >= 2 && t < 4)
          for (let z = 0; z < 8; z++) pourOnto(surface, z * width, water / 8 / 200, 280);
        const box = bodyBox(body, base);
        standIn(rules, surface, footprint(surface, ORIGIN, box), body, box, 0, 0.01);
        stepSurface(rules, surface, air(), 0.01);
      }
      return body;
    };
    const dry = run(0);
    const doused = run(0.2);
    expect(dry.masses[wood]).toBeLessThan(0.05e-3);
    expect(doused.masses[wood]).toBeGreaterThan(0.3e-3);
    expect(doused.flame.power).toBe(0);
    expect(doused.temperature).toBeLessThan(320);
  });
});
