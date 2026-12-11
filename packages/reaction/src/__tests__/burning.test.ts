import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../content/standard';
import { createBody } from '../core/body';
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
