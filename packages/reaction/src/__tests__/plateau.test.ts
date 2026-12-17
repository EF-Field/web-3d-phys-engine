import { SpatialGrid } from '@ecs/core/spatial/SpatialGrid';
import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../content/standard';
import { type Body, createBody, equilibrate, heatCrossing, heatTo, measure } from '../core/body';
import { conductAmong, exposeToFire } from '../core/contact';
import { findCrowd, radiateInCrowd } from '../core/crowd';
import { createAir } from '../core/medium';
import { compileRules } from '../core/rules';
import { stepBody, takeConvected } from '../core/step';

// A transition holds a body's temperature for the heat it takes and no longer: a trace of water
// at its freezing point must not stand for a body that takes any heat there is.

const rules = compileRules(STANDARD_CONTENT);
const water = rules.substance('water');
const FREEZING = 273.15;

/** A scrap of a leaf at the freezing point, `kg` of the water on it half frozen. */
function scrap(kg: number): Body {
  const body = createBody(rules, {
    parts: [
      { substance: 'char', mass: 1e-6 },
      { substance: 'water', mass: kg },
    ],
    temperature: FREEZING - 1e-3,
    area: 6e-3,
  });
  body.enthalpy += body.heatCapacity * 1e-3 + (kg * water.transitions[0].latentHeat) / 2;
  equilibrate(rules, body);
  measure(rules, body);
  expect(body.heatCapacity).toBe(Infinity);
  return body;
}

const ember = () =>
  createBody(rules, { parts: [{ substance: 'char', mass: 1e-3 }], temperature: 1400, area: 6e-3 });

describe('a trace of water at its freezing point', () => {
  it('leaves the body no hotter than what it touches', () => {
    const body = scrap(1e-8);
    const hot = ember();
    const before = body.enthalpy + hot.enthalpy;
    conductAmong(rules, [{ a: body, b: hot, share: 1, conductance: 1e4 }], 0.05);
    expect(body.temperature).toBeGreaterThan(1000);
    expect(body.temperature).toBeLessThanOrEqual(1400);
    expect(body.enthalpy + hot.enthalpy).toBeCloseTo(before, 9);
  });

  it('leaves it no hotter than the flame it stands in, the air or the surroundings', () => {
    const burning = createBody(rules, {
      parts: [{ substance: 'wood', mass: 1e-2 }],
      temperature: 600,
    });
    Object.assign(burning.flame, {
      power: 4e4,
      diameter: 0.3,
      height: 0.6,
      temperature: 1400,
      emissivity: 0.2,
      radiated: 1e4,
    });
    const body = scrap(1e-8);
    const exposure = { immersed: 1, view: 0.5 };
    exposeToFire(rules, burning.flame, [{ body: burning }], body, exposure, 0.05);
    expect(body.temperature).toBeGreaterThan(1000);
    expect(body.temperature).toBeLessThanOrEqual(1400);

    const aired = scrap(1e-8);
    takeConvected(rules, aired, 5, 900);
    expect(aired.temperature).toBeGreaterThan(800);
    expect(aired.temperature).toBeLessThanOrEqual(900);

    const medium = createAir(rules.substances.length);
    medium.oxygen = 0;
    medium.surroundings = 1200;
    const stepped = scrap(1e-8);
    for (let i = 0; i < 40; i++) {
      stepBody(rules, stepped, medium, [], 0.05);
      expect(stepped.temperature).toBeGreaterThan(FREEZING - 1);
      expect(stepped.temperature).toBeLessThan(1200);
    }
  });

  it('leaves it no hotter than the crowd it lies in', () => {
    const grid = new SpatialGrid(1);
    const bodies = [scrap(1e-8), ...Array.from({ length: 20 }, ember)];
    const placed = bodies.map((body, i) => ({
      body,
      box: {
        center: [0.01 * (i % 5), 0.01 * Math.floor(i / 5), 0] as [number, number, number],
        size: [0.05, 0.05, 0.05] as [number, number, number],
      },
    }));
    const crowd = findCrowd(
      placed,
      bodies.map((_, i) => i),
      grid,
    );
    const before = bodies.reduce((sum, body) => sum + body.enthalpy, 0);
    radiateInCrowd(rules, crowd, placed, 5);
    expect(bodies[0].temperature).toBeGreaterThan(FREEZING);
    expect(bodies[0].temperature).toBeLessThanOrEqual(1400);
    const after = bodies.reduce((sum, body) => sum + body.enthalpy, 0);
    expect(after / before).toBeCloseTo(1, 9);
  });
});

describe('plenty of water at its freezing point', () => {
  it('holds the temperature while it melts', () => {
    const body = scrap(1e-3);
    const hot = ember();
    conductAmong(rules, [{ a: body, b: hot, share: 1, conductance: 1e3 }], 0.05);
    expect(body.temperature).toBe(FREEZING);
    expect(hot.temperature).toBeLessThan(1400);
  });

  it('takes the power at its face until the melting is done, then closes on its source', () => {
    const body = scrap(1e-5);
    const { up } = body.plateau;
    const pull = 0.05;
    const power = pull * 1000;
    expect(heatCrossing(body, power, pull, up / power / 2)).toBeCloseTo(up / 2, 9);
    const all = heatTo(body, FREEZING + 1000);
    const taken = heatCrossing(body, power, pull, 1e4);
    expect(taken).toBeCloseTo(all, 9);
  });
});
