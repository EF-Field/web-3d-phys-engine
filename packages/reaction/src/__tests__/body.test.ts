import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../content/standard';
import { createBody, drainLiquid, equilibrate, phaseMassOf, type Body } from '../core/body';
import {
  createGasVolume,
  drainCondensate,
  exchangeWithGas,
  partialPressure,
  sampleGas,
  settleGas,
  type GasVolume,
} from '../core/gas';
import {
  conduct,
  conductAmong,
  electrify,
  exposeToFire,
  wick,
  wickAmong,
  type Contact,
} from '../core/contact';
import { blackbodyRadiance } from '../core/radiance';
import { measureFlame } from '../core/flame';
import {
  bodyBox,
  findCatches,
  findContacts,
  findExposures,
  flameExposure,
  touchingArea,
  type Box,
  type Placed,
  type Vec3,
} from '../core/geometry';
import { findFires } from '../core/fire';
import { createAir, type Medium } from '../core/medium';
import { compileRules, type Rules } from '../core/rules';
import { condensation, plumeReach } from '../core/plume';
import { stepBody, type Source } from '../core/step';
import { vaporPressure } from '../core/vapor';

const rules = compileRules(STANDARD_CONTENT);
const water = rules.substance('water');
const DT = 1 / 60;

function air(overrides: Partial<Medium> = {}): Medium {
  return { ...createAir(rules.substances.length), ...overrides };
}

function active(body: Body, state: string): boolean {
  return (body.states & rules.state(state).bit) !== 0;
}

function run(
  body: Body,
  medium: Medium,
  sources: Source[],
  seconds: number,
  each?: (time: number) => void,
  dt = DT,
  with_: Rules = rules,
): void {
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) {
    stepBody(with_, body, medium, sources, dt);
    each?.((i + 1) * dt);
  }
}

function ledgerEnergy(body: Body): number {
  const l = body.ledger;
  return (
    l.source +
    l.convection +
    l.radiation +
    l.conduction +
    l.flame +
    l.phaseExchange +
    l.reaction +
    l.inflow +
    l.outflow
  );
}

function leaf(moisture = 0): Body {
  return createBody(rules, {
    parts: [
      { substance: 'wood', mass: 1e-3 },
      { substance: 'water', mass: moisture },
    ],
    temperature: 293.15,
    area: 5e-3,
  });
}

describe('enthalpy and phase', () => {
  it('holds the melting point while ice melts, for exactly the latent heat', () => {
    const body = createBody(rules, {
      parts: [{ substance: 'water', mass: 1 }],
      temperature: 263.15,
    });
    const heat = (joules: number): number => {
      body.enthalpy += joules;
      equilibrate(rules, body);
      return body.temperature;
    };
    // 21 kJ to reach 0 °C, 334 kJ to melt, the remaining 45 kJ warms the water
    expect(heat(21000)).toBeCloseTo(273.15, 9);
    expect(heat(100000)).toBe(273.15);
    expect(phaseMassOf(body, water.index, 1)).toBeCloseTo(100000 / 3.34e5, 9);
    expect(body.heatCapacity).toBe(Infinity);
    expect(heat(233999)).toBe(273.15);
    expect(heat(1 + 45000)).toBeCloseTo(273.15 + 45000 / 4186, 6);
    expect(phaseMassOf(body, water.index, 0)).toBe(0);
  });

  it('melts iron by the same law', () => {
    const body = createBody(rules, { parts: [{ substance: 'iron', mass: 1 }], temperature: 1800 });
    const iron = rules.substance('iron');
    // 4.95 kJ to the melting point, then half of the 247 kJ of latent heat
    body.enthalpy += 4950 + 123500;
    equilibrate(rules, body);
    expect(body.temperature).toBe(1811);
    expect(phaseMassOf(body, iron.index, 1)).toBeCloseTo(0.5, 9);
  });

  it('shares one temperature between substances, each melting at its own point', () => {
    const body = createBody(rules, {
      parts: [
        { substance: 'wood', mass: 1 },
        { substance: 'water', mass: 0.1 },
      ],
      temperature: 263.15,
    });
    body.enthalpy += (1700 + 210) * 10 + 0.1 * 3.34e5 * 0.5;
    equilibrate(rules, body);
    expect(body.temperature).toBe(273.15);
    expect(phaseMassOf(body, water.index, 1)).toBeCloseTo(0.05, 9);
  });

  it('gives a vapour pressure near the handbook value from boiling point and latent heat', () => {
    // 2.34 kPa at 20 °C; a constant latent heat overshoots by about a fifth
    expect(vaporPressure(water, 293.15, 101325)).toBeGreaterThan(2000);
    expect(vaporPressure(water, 293.15, 101325)).toBeLessThan(3000);
    expect(vaporPressure(water, 373.15, 101325)).toBeCloseTo(101325, 3);
  });
});

describe('a body in air', () => {
  it('melts an ice block from the warm air and sheds the melt water, down to nothing', () => {
    const body = createBody(rules, {
      parts: [{ substance: 'water', mass: 0.05 }],
      temperature: 268.15,
    });
    const medium = air({ temperature: 303.15 });
    let melting = 0;
    run(
      body,
      medium,
      [],
      1800,
      () => {
        if (active(body, 'frozen') && body.temperature === 273.15) melting++;
      },
      0.5,
    );
    // About 3 W of convection and radiation against 16.7 kJ of latent heat: most of an hour
    expect(melting).toBeGreaterThan(3000);
    expect(body.mass).toBeLessThan(0.045);
    expect(body.mass).toBeGreaterThan(0.01);
    run(body, air({ temperature: 303.15, speed: 2 }), [], 12 * 3600, undefined, 2);
    expect(body.mass).toBeLessThan(1e-6);
    expect(active(body, 'frozen')).toBe(false);
    expect(Number.isFinite(body.enthalpy)).toBe(true);
  });

  it('never gets hotter than what heats it, however little of it is left', () => {
    const body = createBody(rules, {
      parts: [{ substance: 'water', mass: 0.05 }],
      temperature: 268.15,
    });
    const flame: Source[] = [{ kind: 'bath', temperature: 1500, conductance: 200 }];
    let hottest = 0;
    run(body, air(), flame, 600, () => {
      if (body.mass > 0) hottest = Math.max(hottest, body.temperature);
    });
    // All of it has melted, run off and boiled away
    expect(body.mass).toBe(0);
    expect(body.temperature).toBeNaN();
    expect(hottest).toBeLessThanOrEqual(1500);
    expect(body.effluent.liquid[water.index] + body.effluent.gas[water.index]).toBeCloseTo(0.05, 6);
  });

  it('has no temperature when it holds nothing', () => {
    const body = createBody(rules, { parts: [], temperature: 293.15 });
    stepBody(rules, body, air(), [{ kind: 'bath', temperature: 1500, conductance: 200 }], 1);
    expect(body.temperature).toBeNaN();
    expect(body.enthalpy).toBe(0);
    expect(body.mass).toBe(0);
  });

  it('hands the melt water to a basin, losing nothing on the way', () => {
    const ice = createBody(rules, {
      parts: [{ substance: 'water', mass: 0.05 }],
      temperature: 268.15,
    });
    const puddle = createBody(rules, {
      parts: [],
      temperature: 293.15,
      thickness: 3e-3,
      basin: true,
    });
    const medium = air({ temperature: 303.15 });
    const start = ice.enthalpy;
    let moved = 0;
    for (let i = 0; i < 4000; i++) {
      stepBody(rules, ice, medium, [], 0.5);
      moved += ice.effluent.liquid[water.index];
      drainLiquid(ice, puddle);
      stepBody(rules, puddle, medium, [], 0.5);
    }
    expect(puddle.mass).toBeGreaterThan(0.005);
    expect(puddle.temperature).toBeGreaterThan(273.15);
    const exchanged = (body: Body): number =>
      body.ledger.convection + body.ledger.radiation + body.ledger.phaseExchange;
    // The two bodies' enthalpy changed by what each exchanged with the air, and by nothing else
    expect(ice.enthalpy + puddle.enthalpy - start).toBeCloseTo(
      exchanged(ice) + exchanged(puddle),
      5,
    );
    // Water is in the ice, in the puddle or in the air; the air's own vapour condensing on
    // the cold ice is the only thing that adds to it
    const vapour = ice.effluent.gas[water.index] + puddle.effluent.gas[water.index];
    const total = ice.mass + puddle.mass + vapour;
    expect(total).toBeGreaterThan(0.05 - 1e-9);
    expect(total - 0.05).toBeCloseTo(ice.ledger.massIn + puddle.ledger.massIn - moved, 9);
  });

  it('keeps its books: enthalpy and mass change by exactly what crossed the boundary', () => {
    const body = leaf(2e-4);
    const startEnthalpy = body.enthalpy;
    const startMass = body.mass;
    const medium = air({ speed: 1 });
    run(
      body,
      medium,
      [
        { kind: 'bath', temperature: 1300, conductance: 40 },
        { kind: 'pour', substance: 'water', rate: 1e-5, temperature: 290 },
      ],
      20,
    );
    run(body, medium, [], 20);
    // Lit, burnt and wetted along the way: every channel of the ledger has been through use
    expect(body.ledger.released).toBeGreaterThan(1000);
    expect(body.ledger.inflow).toBeGreaterThan(0);
    expect(body.enthalpy - startEnthalpy).toBeCloseTo(ledgerEnergy(body), 6);
    expect(body.mass - startMass).toBeCloseTo(body.ledger.massIn - body.ledger.massOut, 12);
  });

  it('does not depend on the step length', () => {
    const a = createBody(rules, {
      parts: [{ substance: 'water', mass: 0.05 }],
      temperature: 268.15,
    });
    const b = createBody(rules, {
      parts: [{ substance: 'water', mass: 0.05 }],
      temperature: 268.15,
    });
    run(a, air({ temperature: 303.15 }), [], 300, undefined, 1 / 60);
    run(b, air({ temperature: 303.15 }), [], 300, undefined, 1 / 10);
    expect(b.mass / a.mass).toBeCloseTo(1, 2);
  });
});

describe('states', () => {
  it('becomes wet only after water has had time to soak in, and dries out of it', () => {
    const body = leaf();
    const medium = air({ speed: 3 });
    const pour: Source[] = [{ kind: 'pour', substance: 'water', rate: 1e-3, temperature: 293.15 }];
    run(body, medium, pour, 0.1);
    expect(active(body, 'wet')).toBe(false);
    run(body, medium, pour, 10);
    expect(active(body, 'wet')).toBe(true);
    expect(body.saturation).toBeGreaterThan(0.8);

    // Hysteresis: between the two thresholds the state keeps what it was
    let between = 0;
    run(body, air({ temperature: 310, speed: 5 }), [], 1800, () => {
      if (body.saturation > 0.1 && body.saturation < 0.3) {
        between++;
        expect(active(body, 'wet')).toBe(true);
      }
    });
    expect(between).toBeGreaterThan(0);
    expect(active(body, 'wet')).toBe(false);
  });

  it('gates a reaction on a state', () => {
    const gated = compileRules({
      ...STANDARD_CONTENT,
      reactions: STANDARD_CONTENT.reactions.map((reaction) =>
        reaction.id === 'pyrolysis' ? { ...reaction, when: { none: ['wet'] } } : reaction,
      ),
    });
    const body = createBody(gated, {
      parts: [{ substance: 'wood', mass: 1e-3 }],
      temperature: 800,
      area: 5e-3,
    });
    body.states = gated.state('wet').bit;
    const before = body.masses[gated.substance('wood').index];
    stepBody(
      gated,
      body,
      air({ temperature: 800 }),
      [{ kind: 'pour', substance: 'water', rate: 1, temperature: 300 }],
      0,
    );
    expect(body.masses[gated.substance('wood').index]).toBe(before);
  });
});

describe('fire', () => {
  const heater: Source[] = [{ kind: 'bath', temperature: 1300, conductance: 40 }];

  function ignitionTime(body: Body, medium: Medium, limit: number): number {
    let ignited = Infinity;
    run(body, medium, heater, limit, (time) => {
      if (ignited === Infinity && active(body, 'burning')) ignited = time;
    });
    return ignited;
  }

  it('lights a dry leaf, which then burns on its own until nothing of it is left', () => {
    const body = leaf();
    const medium = air();
    const ignited = ignitionTime(body, medium, 10);
    expect(ignited).toBeLessThan(10);
    run(body, medium, [], 120);
    expect(active(body, 'burning')).toBe(false);
    expect(body.ledger.released).toBeGreaterThan(5e3);
    // Burnt out and gone cold, what is left of it is char: a fifth of the wood, less what
    // glowed away
    expect(body.masses[rules.substance('wood').index]).toBeLessThan(1e-9);
    const char = body.masses[rules.substance('char').index];
    expect(char).toBeGreaterThan(1.5e-4);
    expect(char).toBeLessThanOrEqual(2e-4);
    expect(active(body, 'burnt')).toBe(true);
    expect(body.temperature).toBeLessThan(300);
  });

  it('burns char held on a heater down to ash, and the ash falls to dust', () => {
    const body = leaf();
    run(body, air(), heater, 600);
    expect(body.mass).toBe(0);
    const dust = body.effluent.solid;
    expect(dust[rules.substance('char').index]).toBeLessThan(2e-5);
    expect(dust[rules.substance('ash').index]).toBeGreaterThan(5e-6);
  });

  it('burns an ember by its surface, in wind as fast again as the air reaches it', () => {
    const gone = (medium: Medium) => {
      const body = leaf();
      let at = Infinity;
      run(body, medium, heater, 600, (time) => {
        if (at === Infinity && !(body.mass > 0)) at = time;
      });
      return at;
    };
    const still = gone(air());
    const windy = gone(air({ speed: 5 }));
    expect(still).toBeLessThan(400);
    expect(windy).toBeLessThan(still / 3);
  });

  it('has to dry a wet leaf first', () => {
    const dry = ignitionTime(leaf(), air(), 60);
    const wetLeaf = leaf(3e-4);
    let stalled = 0;
    let ignited = Infinity;
    run(wetLeaf, air(), heater, 60, (time) => {
      if (phaseMassOf(wetLeaf, water.index, 1) > 0 && wetLeaf.temperature > 360) stalled += DT;
      if (ignited === Infinity && active(wetLeaf, 'burning')) ignited = time;
    });
    // 0.3 g of water takes about 0.7 kJ to boil off: seconds of the heater spent near 100 °C
    expect(stalled).toBeGreaterThan(2);
    expect(ignited).toBeGreaterThan(dry + stalled);
    expect(ignited).toBeLessThan(60);
  });

  it('does not burn without oxygen: the wood chars and its gases leave unburnt', () => {
    const body = leaf();
    const medium = air({ oxygen: 0 });
    let burned = false;
    let charred = false;
    run(body, medium, heater, 30, () => {
      burned ||= active(body, 'burning') || active(body, 'smoldering');
      charred ||= active(body, 'charred');
    });
    expect(burned).toBe(false);
    expect(charred).toBe(true);
    expect(body.ledger.released).toBe(0);
    // All of the wood became char, and char stays
    expect(body.masses[rules.substance('char').index]).toBeCloseTo(2e-4, 6);
  });
});

describe('a body in a closed box', () => {
  const oxygen = rules.oxygen;
  const DRY_AIR = { oxygen: 0.21, nitrogen: 0.79 };

  function box(volume: number, humidity = 0): GasVolume {
    return createGasVolume(rules, {
      volume,
      temperature: 293.15,
      pressure: 101325,
      composition: DRY_AIR,
      humidity: { water: humidity },
    });
  }

  // The box is insulated and its walls are at the gas's own temperature: nothing crosses them
  function runClosed(
    gas: GasVolume,
    bodies: Body[],
    sources: Source[],
    seconds: number,
    dt: number,
    each?: () => void,
  ): void {
    const medium = air();
    for (let t = 0; t < seconds; t += dt) {
      sampleGas(rules, gas, medium);
      medium.surroundings = bodies[0].mass > 0 ? bodies[0].temperature : medium.temperature;
      for (const body of bodies) {
        stepBody(rules, body, medium, body === bodies[0] ? sources : [], dt);
        exchangeWithGas(body, gas);
      }
      settleGas(rules, gas);
      each?.();
    }
  }

  it('starts as the air it was filled with', () => {
    const gas = box(1, 0.5);
    expect(gas.temperature).toBeCloseTo(293.15, 6);
    expect(gas.pressure).toBeCloseTo(101325, 3);
    // About 1.2 kg of air in a cubic meter; some 10 g of it water vapour at half saturation
    // (a constant latent heat puts the saturation pressure at 20 °C a fifth too high)
    expect(gas.mass).toBeGreaterThan(1.15);
    expect(gas.mass).toBeLessThan(1.25);
    expect(gas.masses[water.index]).toBeGreaterThan(0.007);
    expect(gas.masses[water.index]).toBeLessThan(0.012);
  });

  it('is warmed and humidified by what a heated wet body gives it, with nothing lost', () => {
    const gas = box(0.2);
    const body = createBody(rules, {
      parts: [{ substance: 'water', mass: 0.02 }],
      temperature: 293.15,
      basin: true,
    });
    const startMass = gas.mass + body.mass;
    const startEnthalpy = gas.enthalpy + body.enthalpy;
    runClosed(gas, [body], [{ kind: 'bath', temperature: 350, conductance: 50 }], 3600, 0.25);

    expect(gas.temperature).toBeGreaterThan(300);
    expect(gas.masses[water.index]).toBeGreaterThan(0.002);
    const dew = gas.condensed[water.index];
    expect(gas.mass + body.mass + dew).toBeCloseTo(startMass, 9);
    // Radiation is switched off by the walls following the body, so the source is the only door
    const total = gas.enthalpy + body.enthalpy + gas.condensedEnthalpy;
    expect(total - startEnthalpy).toBeCloseTo(body.ledger.source + body.ledger.radiation, 3);
  });

  it('rains out what the gas cannot hold when it cools', () => {
    const gas = createGasVolume(rules, {
      volume: 1,
      temperature: 313.15,
      pressure: 101325,
      composition: DRY_AIR,
      humidity: { water: 0.9 },
    });
    const basin = createBody(rules, {
      parts: [],
      temperature: 293.15,
      basin: true,
      thickness: 3e-3,
    });
    const start = gas.masses[water.index];
    // Take heat out until the gas is near 10 °C
    for (let i = 0; i < 400 && gas.temperature > 283.15; i++) {
      gas.enthalpy -= 200;
      settleGas(rules, gas);
      drainCondensate(gas, basin);
    }
    expect(basin.masses[water.index]).toBeGreaterThan(0.02);
    expect(basin.masses[water.index] + gas.masses[water.index]).toBeCloseTo(start, 9);
    const saturation = vaporPressure(water, gas.temperature, Infinity);
    expect(partialPressure(rules, gas, water.index)).toBeLessThan(saturation * 1.05);
  });

  it('lets a fire burn only as long as the box has oxygen', () => {
    // 20 liters of air hold 5.6 g of oxygen: far less than 5 g of wood needs
    const gas = box(0.02);
    const body = createBody(rules, {
      parts: [{ substance: 'wood', mass: 0.005 }],
      temperature: 293.15,
      shape: 40,
    });
    const startOxygen = gas.masses[oxygen.index];
    const startMass = gas.mass + body.mass;
    let burned = false;
    runClosed(
      gas,
      [body],
      [{ kind: 'bath', temperature: 1300, conductance: 40 }],
      600,
      0.05,
      () => {
        burned ||= active(body, 'burning');
      },
    );
    expect(burned).toBe(true);
    expect(startOxygen).toBeGreaterThan(0.005);
    expect(gas.masses[oxygen.index]).toBeLessThan(startOxygen * 0.25);
    expect(gas.masses[rules.substance('smoke').index]).toBeGreaterThan(0.004);
    // Fuel is left over, in the body, as the dust its char fell to once it stopped glowing, or
    // as unburnt gas: the fire ended for want of oxygen
    const char = rules.substance('char').index;
    const fuel =
      body.masses[rules.substance('wood').index] +
      body.masses[char] +
      body.effluent.solid[char] +
      gas.masses[rules.substance('volatiles').index];
    expect(fuel).toBeGreaterThan(0.0005);
    // What still glows is fed by the last of the oxygen reaching the char through thin air
    expect(body.flows.released).toBeLessThan(5);
    const dust = body.effluent.solid.reduce((sum, mass) => sum + mass, 0);
    expect(gas.mass + body.mass + dust).toBeCloseTo(startMass, 9);
  });
});

describe('two bodies touching', () => {
  const iron = rules.substance('iron');
  const face: Contact = { share: 1 / 6, conductance: 2000 };
  // Still air at the bodies' own temperature and nothing to radiate to: only the contact acts
  function alone(a: Body, b: Body, seconds: number, dt: number, each?: () => void): void {
    for (let t = 0; t < seconds; t += dt) {
      conduct(rules, a, b, face, dt);
      each?.();
    }
  }

  it('come to the temperature their heat capacities share out', () => {
    const hot = createBody(rules, { parts: [{ substance: 'iron', mass: 0.2 }], temperature: 600 });
    const cold = createBody(rules, { parts: [{ substance: 'iron', mass: 0.1 }], temperature: 300 });
    const start = hot.enthalpy + cold.enthalpy;
    alone(hot, cold, 600, 0.25);
    expect(hot.temperature).toBeCloseTo(500, 3);
    expect(cold.temperature).toBeCloseTo(500, 3);
    expect(hot.enthalpy + cold.enthalpy).toBeCloseTo(start, 6);
    expect(hot.ledger.conduction).toBeCloseTo(-cold.ledger.conduction, 9);
  });

  it('pass heat on through a body between them within one step', () => {
    const make = (temperature: number) =>
      createBody(rules, { parts: [{ substance: 'iron', mass: 0.1 }], temperature });
    const [hot, middle, cold] = [make(900), make(300), make(300)];
    const start = hot.enthalpy + middle.enthalpy + cold.enthalpy;
    const heats = conductAmong(
      rules,
      [
        { ...face, a: hot, b: middle },
        { ...face, a: middle, b: cold },
      ],
      30,
    );
    // One at a time the far body would have got nothing of the hot one's heat in this step
    expect(heats[1]).toBeLessThan(0);
    expect(cold.temperature).toBeGreaterThan(300);
    expect(hot.temperature).toBeGreaterThan(middle.temperature);
    expect(middle.temperature).toBeGreaterThan(cold.temperature);
    expect(hot.enthalpy + middle.enthalpy + cold.enthalpy).toBeCloseTo(start, 6);
  });

  it('does not depend on how the time is cut', () => {
    const make = (): [Body, Body] => [
      createBody(rules, { parts: [{ substance: 'iron', mass: 0.2 }], temperature: 600 }),
      createBody(rules, { parts: [{ substance: 'wood', mass: 0.05 }], temperature: 300 }),
    ];
    const [a, b] = make();
    const [c, d] = make();
    alone(a, b, 20, 0.01);
    alone(c, d, 20, 5);
    expect(b.temperature).toBeGreaterThan(301);
    expect(d.temperature).toBeCloseTo(b.temperature, 6);
    expect(c.temperature).toBeCloseTo(a.temperature, 6);
  });

  it('melts ice with the heat a hot iron block holds, and no more', () => {
    const block = createBody(rules, {
      parts: [{ substance: 'iron', mass: 0.2 }],
      temperature: 573.15,
    });
    const ice = createBody(rules, {
      parts: [{ substance: 'water', mass: 0.05 }],
      temperature: 273.15,
    });
    equilibrate(rules, ice);
    alone(block, ice, 3600, 0.25);
    // 0.2 kg of iron from 300 °C to 0 °C gives 27 kJ: 81 g of ice worth, so all 50 g melt
    const given = 0.2 * iron.cp[0] * 300;
    expect(given / 3.34e5).toBeGreaterThan(0.05);
    const shed = ice.effluent.liquid[water.index];
    expect(shed + ice.mass).toBeCloseTo(0.05, 9);
    expect(phaseMassOf(ice, water.index, 0)).toBeLessThan(1e-6);
    expect(-block.ledger.conduction).toBeLessThanOrEqual(given);
    expect(-block.ledger.conduction).toBeGreaterThan(0.05 * 3.34e5 * 0.99);
    // The better conductor does not matter to where the heat ends up, only to how fast
    expect(block.temperature).toBeLessThan(573.15);
  });

  it('passes less heat through a poor conductor', () => {
    const run = (substance: string): number => {
      const hot = createBody(rules, {
        parts: [{ substance: 'iron', mass: 0.2 }],
        temperature: 600,
      });
      const other = createBody(rules, { parts: [{ substance, mass: 0.05 }], temperature: 300 });
      return conduct(rules, other, hot, face, 0.01) / 0.01;
    };
    expect(run('iron')).toBeGreaterThan(run('wood') * 20);
  });
});

describe('thermal light', () => {
  it('is red at a red heat and white near daylight', () => {
    const [r, g, b] = blackbodyRadiance(1000);
    expect(r).toBeGreaterThan(g * 3);
    expect(g).toBeGreaterThan(b);
    const day = blackbodyRadiance(6500);
    expect(day[1] / day[0]).toBeGreaterThan(0.9);
    expect(day[1] / day[0]).toBeLessThan(1.1);
    expect(day[2] / day[0]).toBeGreaterThan(0.85);
    expect(day[2] / day[0]).toBeLessThan(1.15);
  });

  it('grows by orders of magnitude with temperature', () => {
    expect(blackbodyRadiance(1800)[0]).toBeGreaterThan(blackbodyRadiance(900)[0] * 1e4);
    expect(blackbodyRadiance(0)).toEqual([0, 0, 0]);
  });
});

describe('a flame', () => {
  const lighter: Source[] = [{ kind: 'bath', temperature: 1300, conductance: 40 }];
  // The lighter is held for a second after a flame stands, then taken away
  function light(body: Body, seconds: number, each: (held: boolean) => void): void {
    const medium = air();
    let flaming = 0;
    for (let t = 0; t < seconds; t += DT) {
      if (body.flame.power > 0) flaming += DT;
      const held = flaming < 1;
      stepBody(rules, body, medium, held ? lighter : [], DT);
      each(held);
    }
  }

  it('has a size and a temperature that follow from its power, and feeds itself', () => {
    const body = leaf();
    let alone = 0;
    let height = 0;
    let hottest = 0;
    let strongest = 0;
    light(body, 20, (held) => {
      const { flame } = body;
      if (!(flame.power > 0)) return;
      if (!held) alone += DT;
      height = Math.max(height, flame.height);
      hottest = Math.max(hottest, flame.temperature);
      strongest = Math.max(strongest, flame.power);
    });
    // A leaf's flame: hand-high, kilowatts, well above a red heat and below the adiabatic 2200 K
    expect(height).toBeGreaterThan(0.1);
    expect(height).toBeLessThan(1);
    expect(strongest).toBeGreaterThan(500);
    expect(strongest).toBeLessThan(30000);
    expect(hottest).toBeGreaterThan(1300);
    expect(hottest).toBeLessThan(2000);
    // It went on burning with the lighter gone, to the end of the wood
    expect(alone).toBeGreaterThan(0.5);
    expect(body.masses[rules.substance('wood').index]).toBeLessThan(1e-5);
    // Burnt out: no flame, no temperature
    expect(body.flame.power).toBe(0);
    expect(body.flame.temperature).toBeNaN();
  });

  it('is cooler and more transparent when small', () => {
    const small = leaf();
    const medium = air();
    const flame = rules.reactions.find((reaction) => reaction.def.id === 'flame')!;
    const at = (power: number): Body['flame'] => {
      small.flows.reactionPower[flame.index] = power;
      small.flows.reactionRate[flame.index] = power / flame.def.heat;
      measureFlame(rules, small, medium);
      return { ...small.flame };
    };
    const candle = at(50);
    const fire = at(5000);
    expect(fire.height).toBeGreaterThan(candle.height * 3);
    expect(fire.temperature).toBeGreaterThan(candle.temperature);
    expect(at(5).power).toBe(0);
  });

  it('lights the leaf it washes over, and not the one out of its reach', () => {
    const burn = (immersed: number, view: number): Body => {
      const first = leaf();
      const second = leaf();
      const medium = air();
      light(first, 40, () => {
        stepBody(rules, second, medium, [], DT);
        exposeToFire(rules, first.flame, [{ body: first }], second, { immersed, view }, DT);
      });
      return second;
    };
    const near = burn(0.5, 0.2);
    const far = burn(0, 0);
    const wood = rules.substance('wood').index;
    expect(near.masses[wood]).toBeLessThan(1e-4);
    expect(near.ledger.flame).toBeGreaterThan(100);
    expect(far.masses[wood]).toBeCloseTo(1e-3, 9);
    expect(far.temperature).toBeLessThan(300);
  });
});

describe('a plume', () => {
  function humid(celsius: number, humidity: number): Medium {
    const medium = air({ temperature: celsius + 273.15 });
    medium.vapor[water.index] =
      humidity * vaporPressure(water, medium.temperature, medium.pressure);
    return medium;
  }

  it('turns vapour to fog only where the mixing line crosses saturation', () => {
    const room = humid(20, 0.5);
    // Off boiling water most of the vapour condenses on its way into the room
    expect(condensation(water, 373.15, room).share).toBeGreaterThan(0.5);
    // Off a lukewarm puddle none does
    expect(condensation(water, 303.15, room).share).toBe(0);
    // Breath is invisible in the room and shows in the frost
    expect(condensation(water, 308.15, room).share).toBe(0);
    expect(condensation(water, 308.15, humid(-5, 0.7)).share).toBeGreaterThan(0);
  });

  it('rises white off boiling water and not at all off a cold puddle', () => {
    const pan = (): Body =>
      createBody(rules, {
        parts: [{ substance: 'water', mass: 0.05 }],
        temperature: 293.15,
        thickness: 0.01,
        basin: true,
      });
    const room = humid(20, 0.5);
    const cold = pan();
    run(cold, room, [], 5);
    expect(cold.plume.fog).toBe(0);

    const boiling = pan();
    run(boiling, room, [{ kind: 'bath', temperature: 1300, conductance: 200 }], 60);
    expect(boiling.temperature).toBeGreaterThan(372);
    expect(boiling.plume.fogAlbedo).toBe(1);
    expect(boiling.plume.haze).toBe(0);
    // Thick enough to see across the pan; thinned out, the droplets evaporate again, so the
    // cloud ends a few widths up however much steam there is
    expect(boiling.plume.fog * boiling.plume.diameter).toBeGreaterThan(0.3);
    const reach = plumeReach(rules, boiling.plume, 0.05);
    expect(reach).toBeGreaterThan(boiling.plume.diameter);
    expect(reach).toBeLessThan(40 * boiling.plume.diameter);
  });

  it('steams off water poured on iron far above the boiling point', () => {
    const iron = createBody(rules, {
      parts: [{ substance: 'iron', mass: 0.2 }],
      temperature: 850,
    });
    const pour: Source[] = [{ kind: 'pour', substance: 'water', rate: 5e-4, temperature: 293.15 }];
    let fog = 0;
    run(iron, humid(20, 0.5), pour, 3, () => {
      fog = Math.max(fog, iron.plume.fog);
    });
    // The vapour is born at the water's surface, at the boiling point: it fogs like a
    // kettle's, though the iron under it is hundreds of degrees hotter
    expect(iron.temperature).toBeGreaterThan(600);
    expect(fog).toBeGreaterThan(0);
  });

  it('is pale smoke off wood that chars without burning, darker over a flame', () => {
    const heater: Source[] = [{ kind: 'bath', temperature: 1300, conductance: 40 }];
    const starved = leaf();
    let pale = 0;
    let thickest = 0;
    run(starved, air({ oxygen: 0 }), heater, 10, () => {
      if (starved.plume.haze > thickest) {
        thickest = starved.plume.haze;
        pale = starved.plume.hazeAlbedo;
      }
    });
    expect(thickest).toBeGreaterThan(0);
    expect(pale).toBeGreaterThan(0.8);

    const burning = leaf();
    let dark = 1;
    run(burning, air(), heater, 10, () => {
      if (burning.flame.power > 500) dark = Math.min(dark, burning.plume.hazeAlbedo);
    });
    expect(dark).toBeLessThan(0.6);
  });
});

describe('liquid between touching bodies', () => {
  const touching: Contact = { share: 1 / 6, conductance: 1000 };
  const liquidOf = (body: Body): number => phaseMassOf(body, water.index, 1);

  it('shares out between a wet leaf and a dry one, losing none', () => {
    const wet = leaf(2.5e-4);
    const dry = leaf();
    const start = liquidOf(wet);
    expect(dry.saturation).toBe(0);
    for (let i = 0; i < 600; i++) wick(rules, dry, wet, touching, 0.1);
    expect(liquidOf(dry) + liquidOf(wet)).toBeCloseTo(start, 12);
    expect(dry.saturation).toBeCloseTo(wet.saturation, 2);
    expect(dry.saturation).toBeGreaterThan(0.1);
  });

  it('soaks what stands in a puddle until it holds all it can', () => {
    const puddle = createBody(rules, {
      parts: [{ substance: 'water', mass: 0.05 }],
      temperature: 293.15,
      thickness: 3e-3,
      basin: true,
    });
    const twig = createBody(rules, {
      parts: [{ substance: 'wood', mass: 0.02 }],
      temperature: 293.15,
    });
    for (let i = 0; i < 3000; i++) wick(rules, twig, puddle, touching, 0.1);
    expect(twig.saturation).toBeCloseTo(1, 2);
    expect(liquidOf(twig) + liquidOf(puddle)).toBeCloseTo(0.05, 12);
    // A puddle draws nothing back out of what stands in it
    const held = liquidOf(twig);
    for (let i = 0; i < 100; i++) wick(rules, twig, puddle, touching, 0.1);
    expect(liquidOf(twig)).toBeCloseTo(held, 9);
  });

  it('wets iron only by the film its surface holds', () => {
    const wet = leaf(2.5e-4);
    const nugget = createBody(rules, {
      parts: [{ substance: 'iron', mass: 0.05 }],
      temperature: 293.15,
    });
    for (let i = 0; i < 600; i++) wick(rules, nugget, wet, touching, 0.1);
    expect(liquidOf(nugget)).toBeGreaterThan(0);
    // Iron soaks up nothing: all it can take is a film a tenth of a millimeter thick
    expect(liquidOf(nugget) / 1000).toBeLessThan(nugget.area * 1.01e-4);
    expect(nugget.saturation).toBeCloseTo(wet.saturation, 2);
  });

  it('shares a wet body out among the dry ones drawing on it, and overdraws neither side', () => {
    const wet = createBody(rules, {
      parts: [
        { substance: 'wood', mass: 0.01 },
        { substance: 'water', mass: 0.004 },
      ],
      temperature: 293.15,
    });
    const dry = [0, 1, 2].map(() =>
      createBody(rules, { parts: [{ substance: 'wood', mass: 0.05 }], temperature: 293.15 }),
    );
    const water = rules.substance('water').index;
    const before = wet.masses[water];
    const contacts = dry.map((body) => ({ a: body, b: wet, share: 1, conductance: 0 }));
    let moved = 0;
    for (let i = 0; i < 2000; i++) {
      for (const kg of wickAmong(rules, contacts, 1)) moved += kg;
    }
    expect(moved).toBeGreaterThan(0);
    expect(wet.masses[water]).toBeGreaterThanOrEqual(0);
    const held = dry.reduce((sum, body) => sum + body.masses[water], wet.masses[water]);
    expect(held).toBeCloseTo(before, 12);
    // Alike bodies in alike contact end alike
    expect(dry[1].masses[water]).toBeCloseTo(dry[0].masses[water], 12);
    expect(dry[2].saturation).toBeCloseTo(wet.saturation, 2);
  });
});

describe('bodies in space', () => {
  const box = (center: Vec3, size: Vec3): Box => ({ center, size });

  it('measures where two boxes touch', () => {
    const cube = box([0, 0.5, 0], [1, 1, 1]);
    // Flush against one face
    expect(touchingArea(cube, box([1, 0.5, 0], [1, 1, 1]), 1e-3)).toBeCloseTo(1, 9);
    // Half a face, and a smaller box on top
    expect(touchingArea(cube, box([1, 1, 0], [1, 1, 1]), 1e-3)).toBeCloseTo(0.5, 9);
    expect(touchingArea(cube, box([0, 1.1, 0], [0.2, 0.2, 0.2]), 1e-3)).toBeCloseTo(0.04, 9);
    // A gap, however small past the reach, is no contact
    expect(touchingArea(cube, box([1.01, 0.5, 0], [1, 1, 1]), 1e-3)).toBe(0);
  });

  it('puts a body in a flame by where it is, and wind moves the flame', () => {
    const flame = {
      power: 2000,
      diameter: 0.04,
      height: 0.3,
      temperature: 1600,
      emissivity: 0.03,
      radiated: 60,
    };
    const fire = box([0, 0, 0], [0.03, 0.002, 0.03]);
    const leafAt = (x: number, y: number): Box => box([x, y, 0], [0.03, 0.002, 0.03]);
    const still: Vec3 = [0, 0, 0];
    // Held over the fire it is in the flame; beside it only the near edge is
    expect(flameExposure(flame, fire, leafAt(0, 0.1), still).immersed).toBeGreaterThan(0.3);
    const beside = flameExposure(flame, fire, leafAt(0.02, 0), still);
    expect(beside.immersed).toBeGreaterThan(0);
    expect(beside.immersed).toBeLessThan(0.5);
    // From far enough that the flame is a point, radiation thins with the square of the
    // distance, and a flat leaf turns edge-on to it besides
    const near = flameExposure(flame, fire, leafAt(1, 0.15), still);
    const far = flameExposure(flame, fire, leafAt(2, 0.15), still);
    expect(flameExposure(flame, fire, leafAt(0.2, 0.15), still).immersed).toBe(0);
    expect(near.view / far.view).toBeGreaterThan(4);
    expect(near.view / far.view).toBeLessThan(8);
    // Wind leans the flame over what is downwind of it
    const downwind = leafAt(0.12, 0.1);
    expect(flameExposure(flame, fire, downwind, still).immersed).toBe(0);
    expect(flameExposure(flame, fire, downwind, [2, 0, 0]).immersed).toBeGreaterThan(0.3);
  });

  // Leaves lying in a row, each overlapping the next: lit at one end
  function row(count: number, pitch: number): { leaves: Body[]; placed: () => Placed[] } {
    const leaves = Array.from({ length: count }, () => leaf());
    return {
      leaves,
      placed: () =>
        leaves.map((body, i) => ({
          body,
          // Each lies on the one before, loosely: a curled leaf rests on a few points
          box: bodyBox(body, [i * pitch, i * 7e-4, 0]),
          gap: 1e-3,
        })),
    };
  }

  function burn(
    leaves: Body[],
    placed: () => Placed[],
    seconds: number,
    lighter: Source[] = [{ kind: 'bath', temperature: 1300, conductance: 40 }],
    held = 5,
  ): void {
    const medium = air();
    const steps = Math.round(seconds / DT);
    for (let i = 0; i < steps; i++) {
      const lit = i * DT < held ? lighter : [];
      leaves.forEach((body, n) => stepBody(rules, body, medium, n === 0 ? lit : [], DT));
      const where = placed();
      for (const contact of findContacts(rules, where)) {
        conduct(rules, leaves[contact.a], leaves[contact.b], contact, DT);
      }
      const fires = findFires(rules, where);
      for (const exposure of findExposures(where, fires, [0, 0, 0])) {
        const { flame, members } = fires[exposure.source];
        const sources = members.map((index) => ({ body: leaves[index] }));
        exposeToFire(rules, flame, sources, leaves[exposure.target], exposure, DT);
      }
    }
  }

  it('catches where a flame reaches it and burns from there', () => {
    const flame = {
      power: 2000,
      diameter: 0.04,
      height: 0.3,
      temperature: 1600,
      emissivity: 0.03,
      radiated: 60,
    };
    const fire = createBody(rules, {
      parts: [{ substance: 'wood', mass: 1e-3 }],
      temperature: 293.15,
      area: 5e-3,
    });
    Object.assign(fire.flame, flame);
    const body = leaf();
    const medium = air();
    let caught = Infinity;
    for (let i = 0; i < 4 / DT && caught === Infinity; i++) {
      stepBody(rules, body, medium, [], DT);
      exposeToFire(rules, fire.flame, [{ body: fire }], body, { immersed: 0.3, view: 0 }, DT);
      if (body.flame.power > 0) caught = i * DT;
    }
    // A third of it in the flame: that third is alight long before the leaf as a whole is
    // hot enough to burn, and its own flame takes it from there
    expect(caught).toBeLessThan(3);
    expect(body.lit).toBeGreaterThanOrEqual(0.3);
    expect(body.temperature).toBeLessThan(550);
    run(body, medium, [], 30);
    // All but the last of it, which no longer feeds a flame
    expect(body.masses[rules.substance('wood').index]).toBeLessThan(1e-5);
  });

  it('carries fire along a row of overlapping leaves, and not across a gap', () => {
    const wood = rules.substance('wood').index;
    // Lying mostly on each other, or by less than half
    for (const pitch of [0.012, 0.03]) {
      const close = row(4, pitch);
      burn(close.leaves, close.placed, 60);
      // Every leaf burnt out: no wood is left in any
      for (const body of close.leaves) expect(body.masses[wood]).toBeLessThan(1e-9);
    }
    // A strong flame held on the first leaf burns it out in a moment: the rest still catch
    const torched = row(4, 0.012);
    const torch: Source[] = [{ kind: 'bath', temperature: 1473, conductance: 60 }];
    burn(torched.leaves, torched.placed, 60, torch, 60);
    for (const body of torched.leaves) expect(body.masses[wood]).toBeLessThan(1e-6);

    const apart = row(4, 0.15);
    burn(apart.leaves, apart.placed, 60);
    expect(apart.leaves[0].masses[wood]).toBeLessThan(1e-5);
    for (const body of apart.leaves.slice(1)) {
      expect(body.masses[wood]).toBeGreaterThan(0.9e-3);
    }
  });
});

describe('liquid running off a body', () => {
  const box = (x: number, y: number, side: number, height: number): Box => ({
    center: [x, y + height / 2, 0],
    size: [side, height, side],
  });
  const stone = () =>
    createBody(rules, { parts: [{ substance: 'stone', mass: 1 }], temperature: 300 });

  it('lands on the highest thing under each part of it, and on nothing beside it', () => {
    const placed: Placed[] = [
      { body: stone(), box: box(0, 0.2, 0.1, 0.05) },
      // Under half of it, close below; under all of it, on the floor; beside it
      { body: stone(), box: box(0.05, 0.1, 0.1, 0.02) },
      { body: stone(), box: box(0, 0, 0.3, 0.02) },
      { body: stone(), box: box(0.1, 0.2, 0.1, 0.05) },
    ];
    const from = findCatches(placed).filter((caught) => caught.source === 0);
    expect(from.map((caught) => caught.target)).toEqual([1, 2]);
    expect(from[0].share).toBeCloseTo(0.5, 12);
    expect(from[1].share).toBeCloseTo(0.5, 12);
    // The lowest one has nothing under it
    expect(findCatches(placed).some((caught) => caught.source === 2)).toBe(false);
  });

  it('wets a leaf under melting ice, by the share of the ice over it', () => {
    const ice = createBody(rules, {
      parts: [{ substance: 'water', mass: 0.05 }],
      temperature: 272.15,
    });
    const leaf = createBody(rules, {
      parts: [{ substance: 'wood', mass: 1e-3 }],
      temperature: 293.15,
      area: 5e-3,
    });
    const warm = [{ kind: 'bath' as const, temperature: 330, conductance: 60 }];
    let shed = 0;
    let caught = 0;
    for (let i = 0; i < 1200; i++) {
      stepBody(rules, ice, air(), warm, DT);
      let running = 0;
      for (const mass of ice.effluent.liquid) running += mass;
      shed += running;
      caught += drainLiquid(ice, leaf, 0.25);
      // The rest falls past the leaf
      ice.effluent.liquid.fill(0);
      ice.effluent.liquidEnthalpy = 0;
      stepBody(rules, leaf, air(), [], DT);
    }
    expect(shed).toBeGreaterThan(3e-4);
    expect(caught).toBeCloseTo(shed * 0.25, 9);
    expect(leaf.masses[water.index]).toBeGreaterThan(1e-4);
  });
});

describe('ice held over a burning heap', () => {
  // A heap of leaves lit from below, as the system steps it: flames, contacts, and what runs
  // off one body landing on those under it
  function burn(withIce: boolean): Body[] {
    const leaves = Array.from({ length: 7 }, () =>
      createBody(rules, {
        parts: [{ substance: 'wood', mass: 1e-3 }],
        temperature: 293.15,
        area: 5e-3,
      }),
    );
    const ice = createBody(rules, {
      parts: withIce ? [{ substance: 'water', mass: 0.1 }] : [],
      temperature: 268.15,
    });
    const bodies = [...leaves, ice];
    const height = bodyBox(leaves[0], [0, 0, 0]).size[1];
    const lighter: Source[] = [{ kind: 'bath', temperature: 973.15, conductance: 60 }];
    for (let i = 0; i < 20 / DT; i++) {
      const placed: Placed[] = bodies.map((body, k) => ({
        body,
        box: bodyBox(body, k < 7 ? [k * 0.009, k * height, 0] : [0.03, 7 * height + 0.03, 0]),
        gap: k < 7 ? 1e-3 : undefined,
      }));
      const catches = findCatches(placed);
      bodies.forEach((body, k) => {
        stepBody(rules, body, air(), k === 0 ? lighter : [], DT);
        let left = 1;
        for (const caught of catches) {
          if (caught.source !== k) continue;
          drainLiquid(body, bodies[caught.target], caught.share / left);
          left -= caught.share;
        }
        // The rest falls to the ground
        body.effluent.liquid.fill(0);
        body.effluent.liquidEnthalpy = 0;
      });
      for (const contact of findContacts(rules, placed)) {
        conduct(rules, bodies[contact.a], bodies[contact.b], contact, DT);
        wick(rules, bodies[contact.a], bodies[contact.b], contact, DT);
      }
      const fires = findFires(rules, placed);
      for (const exposure of findExposures(placed, fires, [0, 0, 0])) {
        const { flame, members } = fires[exposure.source];
        const sources = members.map((index) => ({ body: bodies[index] }));
        exposeToFire(rules, flame, sources, bodies[exposure.target], exposure, DT);
      }
    }
    return bodies;
  }

  it('melts in the flames, and its water puts out the leaves it drips on', () => {
    const wood = rules.substance('wood').index;
    const alone = burn(false);
    for (let k = 0; k < 7; k++) expect(alone[k].masses[wood]).toBeLessThan(0.05e-3);
    const under = burn(true);
    expect(under[7].mass).toBeLessThan(0.099);
    // The top of the heap is left, wet and out
    for (const k of [5, 6]) {
      expect(under[k].masses[wood]).toBeGreaterThan(0.9e-3);
      expect(under[k].masses[water.index]).toBeGreaterThan(0.3e-3);
      expect(under[k].flame.power).toBe(0);
    }
  });
});

describe('a body in an electric network', () => {
  it('takes the heat its current left in it, and is charged while it stands at a potential', () => {
    const body = createBody(rules, {
      parts: [{ substance: 'iron', mass: 0.05 }],
      temperature: 293.15,
    });
    const before = body.enthalpy;
    electrify(body, 500, 2e-9, 5e3, 0.1);
    stepBody(rules, body, air(), [], 1e-3);
    expect(body.ledger.electric).toBe(500);
    expect(body.enthalpy - before).toBeGreaterThan(499);
    expect(body.temperature).toBeGreaterThan(293.15 + 15);
    expect(active(body, 'charged')).toBe(true);
    electrify(body, 0, 0, 0, 0.1);
    stepBody(rules, body, air(), [], 1e-3);
    expect(active(body, 'charged')).toBe(false);
  });
});

describe('water poured on a hot body', () => {
  it('quenches it past the boiling point and on toward the water, the books closed', () => {
    const body = createBody(rules, {
      parts: [{ substance: 'iron', mass: 0.05 }],
      temperature: 873.15,
    });
    const pour: Source[] = [{ kind: 'pour', substance: 'water', rate: 1e-3, temperature: 293.15 }];
    const medium = air();
    const before = body.enthalpy;
    let below = 0;
    let elapsed = 0;
    let boiled = 0;
    while (elapsed < 60) {
      stepBody(rules, body, medium, pour, 0.1);
      elapsed += 0.1;
      if (below === 0 && body.temperature < 372) below = elapsed;
      boiled = body.effluent.gas[rules.substance('water').index];
    }
    // 50 g of iron from 600 to 100 °C gives 11 kJ: some 4 g of water boiled off, in seconds
    expect(below).toBeGreaterThan(2);
    expect(below).toBeLessThan(12);
    expect(boiled).toBeGreaterThan(2e-3);
    expect(boiled).toBeLessThan(6e-3);
    // The stream goes on cooling it once nothing boils: a minute later it is near the water
    expect(body.temperature).toBeLessThan(293.15 + 5);
    const { ledger } = body;
    const received =
      ledger.source +
      ledger.convection +
      ledger.radiation +
      ledger.phaseExchange +
      ledger.reaction +
      ledger.inflow +
      ledger.outflow;
    expect(body.enthalpy - before).toBeCloseTo(received, 3);
  });
});
