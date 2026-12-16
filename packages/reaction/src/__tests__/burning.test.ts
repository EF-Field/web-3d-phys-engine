import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../content/standard';
import { createBody } from '../core/body';
import { conductAmong, exposeToFire } from '../core/contact';
import { createAir } from '../core/medium';
import { compileRules } from '../core/rules';
import { burnYield, stepBody, type Burning, type Source } from '../core/step';

const rules = compileRules(STANDARD_CONTENT);
const lit: Source[] = [{ kind: 'bath', temperature: 973.15, conductance: 60 }];

function leaf() {
  return createBody(rules, {
    parts: [{ substance: 'wood', mass: 1e-3 }],
    temperature: 293.15,
    area: 5e-3,
  });
}

function burningState(): Burning {
  return {
    granted: [],
    asked: [],
    reserved: new Float64Array(rules.substances.length),
    fed: 0,
    flame: 0,
    answered: 0,
    covered: 0,
    rising: new Float64Array(rules.reactions.length),
  };
}

describe('burning asked of the air', () => {
  it('burns nothing that needs oxygen until the asking is served', () => {
    const body = leaf();
    const medium = createAir(rules.substances.length);
    const burning = burningState();
    let asked = 0;
    for (let i = 0; i < 600; i++) {
      stepBody(rules, body, medium, lit, 1 / 60, burning);
      for (const burn of burning.asked.splice(0)) {
        asked += burn.mass;
        burning.reserved[rules.reactions[burn.reaction].reactant] -= burn.mass;
      }
    }
    expect(asked).toBeGreaterThan(0);
    expect(body.ledger.released).toBe(0);
    expect(body.flame.power).toBe(0);
    expect(body.exchange.intake[rules.oxygen.index]).toBe(0);
  });

  it('burns what it is granted in its next step, and keeps it from drifting off meanwhile', () => {
    const body = leaf();
    const medium = createAir(rules.substances.length);
    const burning = burningState();
    let granted = 0;
    let oxygen = 0;
    let flamed = false;
    for (let i = 0; i < 600; i++) {
      stepBody(rules, body, medium, lit, 1 / 60, burning);
      flamed ||= body.flame.power > 0;
      for (const burn of burning.asked.splice(0)) {
        granted += burn.mass;
        oxygen += burnYield(rules, burn).oxygen;
        burning.granted.push(burn);
        burning.answered = 1 / 60;
      }
    }
    expect(flamed).toBe(true);
    expect(granted).toBeGreaterThan(1e-4);
    // All that was granted burnt: none of it was left to vent or to be asked for again
    expect(body.ledger.massIn).toBeCloseTo(oxygen - burnYieldPending(burning), 9);
    // The flame gave its fuel some of what the burning gave off
    expect(burning.fed).toBeGreaterThan(0);
  });
});

/** kg of oxygen the burning still waiting to happen would take. */
function burnYieldPending(burning: Burning): number {
  return burning.granted.reduce((sum, burn) => sum + burnYield(rules, burn).oxygen, 0);
}

describe('a flame standing over a body', () => {
  it('chars no more of it than its heat pays for, however long the step after is', () => {
    const burning = leaf();
    Object.assign(burning.flame, {
      power: 400,
      diameter: 0.05,
      height: 0.1,
      temperature: 1400,
      emissivity: 0.04,
      radiated: 40,
    });
    const body = createBody(rules, {
      parts: [{ substance: 'wood', mass: 1e-5 }],
      temperature: 320,
      area: 1e-2,
    });
    const medium = createAir(rules.substances.length);
    const short = 5e-4;
    const exposure = { immersed: 0.5, view: 0.1 };
    const heat = exposeToFire(rules, burning.flame, [{ body: burning }], body, exposure, short);
    expect(heat).toBeGreaterThan(0);
    stepBody(rules, body, medium, [], 0.05);
    const { def } = rules.reactions.find((reaction) => reaction.def.front !== undefined)!;
    const charred = body.masses[rules.substance('char').index];
    expect((charred / def.products[0].yield) * -def.heat).toBeLessThanOrEqual(heat);
    expect(body.temperature).toBeGreaterThan(290);
  });
});

describe('a body between an ember and a cold one', () => {
  it('chars no more of itself than the heat that stayed in it pays for', () => {
    const block = (substance: string, temperature: number) =>
      createBody(rules, { parts: [{ substance, mass: 1 }], temperature, area: 1e-2 });
    const between = createBody(rules, {
      parts: [{ substance: 'wood', mass: 1e-5 }],
      temperature: 320,
      area: 1e-2,
    });
    const contact = { share: 1, conductance: 500 };
    const ember = block('iron', 900);
    const cold = block('iron', 250);
    conductAmong(
      rules,
      [
        { ...contact, a: between, b: ember },
        { ...contact, a: between, b: cold },
      ],
      0.05,
    );
    const stayed = between.ledger.conduction;
    expect(stayed).toBeGreaterThan(0);
    expect(between.pilot.temperature).toBeCloseTo(900, 6);
    expect(between.pilot.heat).toBeCloseTo(stayed, 9);
  });
});

describe('a body too thin for the steps it is taken in', () => {
  it('comes to the temperature of what it faces and not past it', () => {
    const body = createBody(rules, {
      parts: [{ substance: 'char', mass: 3e-7 }],
      temperature: 6000,
      area: 4e-3,
    });
    const medium = createAir(rules.substances.length);
    medium.oxygen = 0;
    let last = body.temperature;
    for (let i = 0; i < 20; i++) {
      stepBody(rules, body, medium, [], 0.05);
      expect(body.temperature).toBeLessThanOrEqual(last + 1e-6);
      expect(body.temperature).toBeGreaterThan(medium.temperature - 1e-6);
      last = body.temperature;
    }
    expect(last).toBeCloseTo(medium.temperature, 1);
  });

  it('is brought to a bath it stands in and not past it', () => {
    const body = createBody(rules, {
      parts: [{ substance: 'char', mass: 1e-8 }],
      temperature: 300,
      area: 4e-3,
    });
    const medium = createAir(rules.substances.length);
    medium.oxygen = 0;
    const bath: Source[] = [{ kind: 'bath', temperature: 1700, conductance: 300 }];
    for (let i = 0; i < 20; i++) {
      stepBody(rules, body, medium, bath, 0.05);
      expect(body.temperature).toBeGreaterThan(299);
      expect(body.temperature).toBeLessThan(1700);
    }
  });
});

describe('heat a pilot gave a body that has gone on from it', () => {
  it('chars nothing: the body is no hotter than what is about it', () => {
    const body = createBody(rules, {
      parts: [{ substance: 'wood', mass: 1e-5 }],
      temperature: 293.15,
      area: 1e-2,
    });
    body.lit = 1;
    Object.assign(body.pilot, { temperature: 1500, heat: 1, share: 0.5 });
    const medium = createAir(rules.substances.length);
    // A gust has left the air thin and cold
    medium.temperature = 143;
    medium.tied = true;
    stepBody(rules, body, medium, [], 0.05);
    expect(body.masses[rules.substance('char').index]).toBeLessThan(1e-12);
    expect(body.temperature).toBeGreaterThan(290);
  });
});
