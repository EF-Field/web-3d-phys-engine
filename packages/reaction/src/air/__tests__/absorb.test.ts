import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../../content/standard';
import { compileRules } from '../../core/rules';
import { createAirGrid, settleAir, WINDOW_ABSORB } from '../air';
import { airVelocityAt, pushAir } from '../momentum';
import { absorbRate, advanceAir } from '../step';

const rules = compileRules(STANDARD_CONTENT);

describe('the absorbing layer', () => {
  it('rises from nothing a layer deep to its full rate at the open boundary', () => {
    const open = { sides: true, top: true };
    const layer = { sides: 4, top: 4, rate: 40, round: false };
    expect(absorbRate(40, 12, 40, open, layer, 20, 6, 20)).toBe(0);
    expect(absorbRate(40, 12, 40, open, layer, 0, 6, 20)).toBe(40);
    expect(absorbRate(40, 12, 40, open, layer, 20, 12, 20)).toBe(40);
    const rates = [3, 2, 1].map((x) => absorbRate(40, 12, 40, open, layer, x, 6, 20));
    expect(rates[0]).toBeLessThan(rates[1]);
    expect(rates[1]).toBeLessThan(rates[2]);
    // A closed boundary absorbs nothing
    expect(absorbRate(40, 12, 40, { sides: false, top: false }, layer, 0, 12, 0)).toBe(0);
  });

  it('is as deep the same distance from the middle every way when round, thinner under the top', () => {
    const open = { sides: true, top: true };
    const layer = { sides: 4, top: 2, rate: 40, round: true };
    const at = (x: number, z: number) => absorbRate(40, 12, 40, open, layer, x, 1, z);
    // 18 cells from the middle along an axis and along the diagonal
    expect(at(38, 20)).toBeCloseTo(at(20 + 18 * Math.SQRT1_2, 20 + 18 * Math.SQRT1_2), 9);
    expect(at(38, 20)).toBeCloseTo(10, 9);
    // The corners beyond the circle are all layer
    expect(at(38, 38)).toBe(40);
    expect(at(30, 20)).toBe(0);
    // Three cells under the top is outside its layer of two, and inside one of four
    expect(absorbRate(40, 12, 40, open, layer, 20, 9, 20)).toBe(0);
    expect(absorbRate(40, 12, 40, open, { ...layer, top: 4 }, 20, 9, 20)).toBeGreaterThan(0);
  });

  it('meets the wind beyond the grid with no jump where a gust runs out of it', () => {
    const air = createAirGrid(rules, {
      size: [32, 8, 32],
      cellSize: 0.25,
      origin: [-4, 0, -4],
      wind: [1, 0, 0],
      absorb: WINDOW_ABSORB,
      atmosphere: {
        temperature: 293.15,
        pressure: 101325,
        composition: { nitrogen: 0.79, oxygen: 0.21 },
      },
    });
    settleAir(rules, air);
    // A gust along x through the middle, running out through the east side
    pushAir(air, [
      {
        shape: { kind: 'box', center: [2, 0.5, 0], size: [3, 1, 2] },
        impulse: [6 * 1.2 * 6, 0, 0],
      },
    ]);
    for (let i = 0; i < 30; i++) advanceAir(rules, air, 1 / 60);
    const inside = airVelocityAt(air, [3.99, 0.5, 0]);
    const beyond = airVelocityAt(air, [4.01, 0.5, 0]);
    // Without the layer the last face runs 0.6 m/s past the wind
    expect(Math.abs(inside[0] - beyond[0])).toBeLessThan(0.3);
    // Deeper in, the gust still runs
    expect(airVelocityAt(air, [2.5, 0.5, 0])[0]).toBeGreaterThan(1.5);
  });
});
