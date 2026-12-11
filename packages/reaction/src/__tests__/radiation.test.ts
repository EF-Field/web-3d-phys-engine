import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../content/standard';
import { createBody, type Body } from '../core/body';
import { conductThrough, radiantLink } from '../core/contact';
import { findSights, type Box, type Placed } from '../core/geometry';
import { createAir, gapAccess, heatTransferCoefficient } from '../core/medium';
import { compileRules } from '../core/rules';
import { stepBody, takeConvected } from '../core/step';

const rules = compileRules(STANDARD_CONTENT);

function iron(celsius: number): Body {
  return createBody(rules, {
    parts: [{ substance: 'iron', mass: 0.1 }],
    temperature: celsius + 273.15,
  });
}

function plate(body: Body, y: number, x = 0): Placed {
  const box: Box = { center: [x, y, 0], size: [0.1, 0.002, 0.1] };
  return { body, box };
}

describe('bodies that see each other', () => {
  it('gives two plates lying close the whole of their faces', () => {
    const sights = findSights([plate(iron(20), 0), plate(iron(20), 0.003)]);
    expect(sights).toHaveLength(1);
    expect(sights[0].area).toBeGreaterThan(0.95 * 0.01);
    expect(sights[0].area).toBeLessThanOrEqual(0.01);
  });

  it('gives two plates far apart what one covers of the other half space', () => {
    // Small faces on one axis: A·A / (π d²)
    const [sight] = findSights([plate(iron(20), 0), plate(iron(20), 1)]);
    expect(sight.area).toBeCloseTo((0.01 * 0.01) / Math.PI, 5);
  });

  it('gives nothing to two plates lying side by side', () => {
    const sights = findSights([plate(iron(20), 0), plate(iron(20), 0, 0.2)]);
    expect(sights.reduce((sum, sight) => sum + sight.area, 0)).toBeLessThan(1e-4);
  });

  it('hides what lies behind a plate in between', () => {
    const sights = findSights([plate(iron(20), 0), plate(iron(20), 0.003), plate(iron(20), 0.006)]);
    const between = (a: number, b: number) =>
      sights.find((sight) => sight.a === a && sight.b === b)?.area ?? 0;
    expect(between(0, 1)).toBeGreaterThan(0.0095);
    expect(between(1, 2)).toBeGreaterThan(0.0095);
    expect(between(0, 2)).toBeLessThan(0.0005);
  });
});

describe('radiation between bodies', () => {
  it('passes heat from the hotter to the colder and loses none', () => {
    const hot = iron(600);
    const cold = iron(20);
    const before = hot.enthalpy + cold.enthalpy;
    const link = radiantLink(hot, cold, 0.01)!;
    // Two iron faces at 873 K and 293 K over 100 cm²
    const emissivity = 1 / (2 / hot.emissivity - 1);
    const expected = emissivity * 5.670374e-8 * 0.01 * (873.15 ** 4 - 293.15 ** 4);
    const [heat] = conductThrough(rules, [link], 0.1);
    expect(-heat / 0.1).toBeCloseTo(expected, 0);
    expect(hot.enthalpy + cold.enthalpy).toBeCloseTo(before, 6);
    expect(hot.ledger.radiation).toBeCloseTo(heat, 9);
    expect(cold.ledger.radiation).toBeCloseTo(-heat, 9);
    expect(cold.ledger.conduction).toBe(0);
  });

  it('exchanges nothing between bodies at one temperature', () => {
    const [heat] = conductThrough(rules, [radiantLink(iron(300), iron(300), 0.01)!], 1);
    expect(heat).toBeCloseTo(0, 9);
  });

  it('radiates to the surroundings only from the surface that sees them', () => {
    const lost = (open: number) => {
      const body = iron(600);
      const medium = { ...createAir(rules.substances.length), open };
      stepBody(rules, body, medium, [], 0.1);
      return body.ledger.radiation;
    };
    expect(lost(0)).toBe(0);
    expect(lost(0.5) / lost(1)).toBeCloseTo(0.5, 2);
  });
});

describe('the air in a gap between two bodies', () => {
  const air = createAir(rules.substances.length);

  it('stands still where the gap is narrower than a boundary layer, and is free in a wide one', () => {
    // Still air: 0.026 / 5.7, about 4.6 mm of standing air on a surface
    expect(gapAccess(air, 0.026, 1e-3)).toBeLessThan(0.2);
    expect(gapAccess(air, 0.026, 0.1)).toBeGreaterThan(0.95);
    // Wind thins the boundary layer: it gets into a gap still air leaves alone
    expect(gapAccess({ ...air, speed: 5 }, 0.026, 1e-3)).toBeGreaterThan(0.45);
  });

  it('gives a surface the air does not reach neither convection nor oxygen', () => {
    expect(heatTransferCoefficient({ ...air, access: 0.25 })).toBeCloseTo(5.7 / 4, 9);
    const cooled = (access: number) => {
      const body = iron(600);
      stepBody(rules, body, { ...air, access }, [], 0.1);
      return body.ledger.convection;
    };
    expect(cooled(0)).toBe(0);
    expect(cooled(0.5) / cooled(1)).toBeCloseTo(0.5, 2);
  });
});

describe('a body whose convection the air settles', () => {
  it('leaves convection out of its own step', () => {
    const body = iron(600);
    stepBody(rules, body, { ...createAir(rules.substances.length), tied: true }, [], 0.1);
    expect(body.ledger.convection).toBe(0);
    expect(body.ledger.radiation).toBeLessThan(0);
  });

  it('books what the air found, and no more than brings it to the air', () => {
    const body = iron(600);
    const before = body.enthalpy;
    expect(takeConvected(rules, body, -50, 293.15)).toBe(-50);
    expect(body.enthalpy).toBeCloseTo(before - 50, 9);
    expect(body.ledger.convection).toBe(-50);
    // Far more than the body has above the air: it stops at the air's temperature and the
    // rest goes back with its account
    const most = body.heatCapacity * (293.15 - body.temperature);
    const kept = takeConvected(rules, body, most * 3, 293.15);
    expect(kept).toBeCloseTo(most, 6);
    expect(body.exchange.heat).toBeCloseTo(most * 2, 6);
  });
});
