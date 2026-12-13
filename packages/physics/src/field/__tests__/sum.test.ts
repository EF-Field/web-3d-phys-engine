import { describe, expect, it } from 'vitest';
import { wells } from '../equilibrium';
import { accelerationAt } from '../law';
import { potential, sample, type Source, sum } from '../sum';

const G = 9.81;
const attractor = (x: number, strength = 40, radius = 3, y = 2): Source => ({
  region: { kind: 'cylinder', base: [x, y - 2, 0], radius, height: 5 },
  law: { kind: 'radial', strength: -strength, core: 0.25 },
  at: [x, y, 0],
  damping: 2,
});

describe('summed fields', () => {
  it('gives at a point the sum of the sources that reach it, and their dampings added', () => {
    const field = sum([attractor(-1), attractor(1), attractor(8)]);
    const p = [0.3, 1.2, 0.4];
    const a = [0, 0, 0];
    const rate = sample(a, 0, field, p);
    const expected = [0, 0, 0];
    const one = [0, 0, 0];
    for (const source of field.sources.slice(0, 2)) {
      accelerationAt(one, 0, source.law, source.at, p);
      for (let k = 0; k < 3; k++) expected[k] += one[k];
    }
    for (let k = 0; k < 3; k++) expect(a[k]).toBeCloseTo(expected[k], 10);
    expect(rate).toBe(4);
  });

  it('gives nothing where no source reaches', () => {
    const a = [1, 1, 1];
    expect(sample(a, 0, sum([attractor(0)]), [10, 1, 0])).toBe(0);
    expect(a).toEqual([0, 0, 0]);
  });

  it('accelerates down the slope of its potential, gravity included', () => {
    const field = sum([
      attractor(-1),
      attractor(1),
      {
        region: { kind: 'box', center: [0, 2, 0], size: [8, 8, 8] },
        law: { kind: 'radial', strength: -30, core: 0.5, falloff: 'inverseSquare' },
        at: [0.5, 3, 0.5],
        damping: 0,
      },
      {
        region: { kind: 'box', center: [0, 2, 0], size: [8, 8, 8] },
        law: { kind: 'uniform', acceleration: [1, 4, -2] },
        at: [0, 0, 0],
        damping: 0,
      },
    ]);
    const h = 1e-5;
    for (const p of [
      [0.2, 1.5, 0.3],
      [-0.9, 2.1, 0.05],
      [0.6, 3.1, 0.4],
    ]) {
      const a = [0, 0, 0];
      sample(a, 0, field, p);
      a[1] -= G;
      for (let k = 0; k < 3; k++) {
        const ahead = [...p];
        const behind = [...p];
        ahead[k] += h;
        behind[k] -= h;
        const slope = (potential(field, ahead, G) - potential(field, behind, G)) / (2 * h);
        expect(-slope).toBeCloseTo(a[k], 4);
      }
    }
  });

  it('finds the well of one attractor just under its source, where its core holds gravity', () => {
    const [well, ...others] = wells(sum([attractor(0)]), G);
    expect(others).toHaveLength(0);
    expect(well.at[0]).toBeCloseTo(0, 6);
    expect(well.at[1]).toBeCloseTo(2 - (G * 0.25) / 40, 6);
  });

  it('finds one well between two overlapping attractors, under the middle of their sources', () => {
    const found = wells(sum([attractor(-1), attractor(1)]), G);
    expect(found).toHaveLength(1);
    const [x, y, z] = found[0].at;
    expect(x).toBeCloseTo(0, 6);
    expect(z).toBeCloseTo(0, 6);
    // Each pulls at 40 along its line to the well: their vertical parts hold gravity
    expect(y).toBeCloseTo(2 - Math.tan(Math.asin(G / 80)), 6);
    expect(found[0].sources).toEqual([0, 1]);
  });

  it('finds one well however many constant attractors overlap', () => {
    const sources = [attractor(-2), attractor(0.3), attractor(1.7), attractor(-0.6, 25, 4, 2.5)];
    sources[1].at[2] = 1;
    sources[2].at[2] = -0.8;
    const field = sum(sources);
    const found = wells(field, G);
    expect(found).toHaveLength(1);
    const a = [0, 0, 0];
    sample(a, 0, field, found[0].at);
    expect(Math.hypot(a[0], a[1] - G, a[2])).toBeLessThan(1e-4);
  });

  it('finds a well each for attractors that do not reach each other’s', () => {
    expect(wells(sum([attractor(-8), attractor(8)]), G)).toHaveLength(2);
  });

  it('finds no well where a lift stronger than gravity lets nothing rest', () => {
    const lift: Source = {
      region: { kind: 'box', center: [0, 2, 0], size: [20, 20, 20] },
      law: { kind: 'uniform', acceleration: [0, 60, 0] },
      at: [0, 0, 0],
      damping: 0,
    };
    expect(wells(sum([attractor(0, 40, 9), lift]), G)).toHaveLength(0);
  });
});
