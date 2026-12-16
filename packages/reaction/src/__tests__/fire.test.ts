import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../content/standard';
import { createBody } from '../core/body';
import { exposeToFire, FireHeat } from '../core/contact';
import { findFires } from '../core/fire';
import { findExposures, type Placed } from '../core/geometry';
import { compileRules } from '../core/rules';

const rules = compileRules(STANDARD_CONTENT);
const DT = 1 / 60;

// A leaf lying flat at (x, y, z), alight with `power` W where it is given any
function leaf(x: number, y: number, z: number, power = 0): Placed {
  const body = createBody(rules, {
    parts: [{ substance: 'wood', mass: 1e-3 }],
    temperature: 300,
    area: 8e-3,
  });
  if (power > 0) {
    Object.assign(body.flame, {
      power,
      diameter: 0.05,
      height: 0.1,
      temperature: 1400,
      emissivity: 0.04,
      radiated: 0.1 * power,
    });
  }
  return { body, box: { center: [x, y, z], size: [0.08, 0.002, 0.05] } };
}

describe('flames standing together as one fire', () => {
  it('leaves a flame alone in its cell as it is', () => {
    const placed = [leaf(0.1, 0, 0.1, 200), leaf(0.6, 0, 0.1, 100), leaf(0.12, 0.01, 0.1)];
    const fires = findFires(rules, placed);
    expect(fires).toHaveLength(2);
    expect(fires[0].flame).toBe(placed[0].body.flame);
    expect(fires[0].box).toBe(placed[0].box);
    // It reaches the leaf over it and not the one it burns on
    const reached = findExposures(placed, fires, [0, 0, 0]).filter((each) => each.source === 0);
    expect(reached.map((each) => each.target)).toContain(2);
    expect(reached.map((each) => each.target)).not.toContain(0);
  });

  it('makes one fire of the flames of a cell: their power together, over the ground they cover', () => {
    const placed = [leaf(0.05, 0, 0.1, 300), leaf(0.15, 0.004, 0.1, 100), leaf(0.1, 0.008, 0.12)];
    const [fire, ...others] = findFires(rules, placed);
    expect(others).toHaveLength(0);
    expect(fire.members).toEqual([0, 1]);
    expect(fire.flame.power).toBe(400);
    expect(fire.flame.radiated).toBeCloseTo(40, 9);
    expect(fire.flame.temperature).toBeCloseTo(1400, 9);
    expect(fire.box.size[0]).toBeCloseTo(0.18, 9);
    // As one fire it stands higher than either flame alone
    expect(fire.flame.height).toBeGreaterThan(0.1);
    // The fire reaches the bodies it burns on as well
    const targets = findExposures(placed, [fire], [0, 0, 0]).map((each) => each.target);
    expect(targets.sort()).toEqual([0, 1, 2]);
  });

  it('feeds a body that burns in the fire from the other flames only, each by what it has', () => {
    const placed = [leaf(0.05, 0, 0.1, 300), leaf(0.15, 0.004, 0.1, 100), leaf(0.1, 0.008, 0.12)];
    const [fire] = findFires(rules, placed);
    const sources = fire.members.map((index) => ({ body: placed[index].body }));
    const exposure = { immersed: 0.5, view: 0.1 };
    const own = placed[1].body;
    const taken = exposeToFire(rules, fire.flame, sources, own, exposure, DT);
    expect(taken).toBeGreaterThan(0);
    expect(own.exchange.heat).toBe(0);
    expect(placed[0].body.exchange.heat).toBeCloseTo(-taken, 12);
    // A body that does not burn in it takes of both, three parts to one
    const before = placed[0].body.exchange.heat;
    const other = exposeToFire(rules, fire.flame, sources, placed[2].body, exposure, DT);
    expect(placed[0].body.exchange.heat - before).toBeCloseTo(-0.75 * other, 12);
    expect(own.exchange.heat).toBeCloseTo(-0.25 * other, 12);
  });

  it('gives many bodies in one step what it gives them one by one', () => {
    const DRAWN = 40;
    const scene = () => {
      const placed = Array.from({ length: 12 }, (_, i) =>
        leaf(0.02 + 0.015 * i, 0.003 * i, 0.1, i < 8 ? 50 + 40 * i : 0),
      );
      // Hotter than the fire: it heats the flames
      placed[11].body.temperature = 1600;
      const [fire] = findFires(rules, placed);
      const sources = fire.members.map((index) => ({
        body: placed[index].body,
        burning: {
          granted: [],
          asked: [],
          reserved: new Float64Array(rules.substances.length),
          fed: 0,
          flame: placed[index].body.flame.power * DT,
          answered: 0,
          covered: 0,
          rising: new Float64Array(rules.reactions.length),
        },
      }));
      return { placed, flame: fire.flame, sources };
    };
    const exposure = { immersed: 0.4, view: 0.1 };
    const one = scene();
    const together = scene();
    const fire = new FireHeat(together.sources, DT);
    for (let round = 0; round < DRAWN; round++) {
      one.placed.forEach(({ body }, index) => {
        const alone = exposeToFire(rules, one.flame, one.sources, body, exposure, DT);
        const other = together.placed[index].body;
        const among = exposeToFire(rules, together.flame, fire, other, exposure, DT);
        expect(among).toBeCloseTo(alone, 9);
      });
    }
    fire.close();
    const had = one.sources.reduce((sum, { body }) => sum + body.flame.power * DT, 0);
    const left = one.sources.reduce((sum, { burning }) => sum + burning.flame, 0);
    // The flames gave a good part of what they had
    expect(left).toBeLessThan(0.5 * had);
    one.sources.forEach(({ burning }, index) => {
      expect(together.sources[index].burning.flame).toBeCloseTo(burning.flame, 9);
      expect(together.sources[index].burning.fed).toBeCloseTo(burning.fed, 9);
    });
  });
});
