import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../../content/standard';
import { createBody } from '../../core/body';
import { compileRules } from '../../core/rules';
import {
  bodyCapacitance,
  bodyConductivity,
  electricContact,
  layerConductance,
} from '../conductors';
import { STANDARD_ELECTRIC } from '../content';
import {
  createNetwork,
  hold,
  potential,
  release,
  stepNetwork,
  storedEnergy,
  type ElectricEdge,
  type ElectricGap,
  type ElectricNetwork,
} from '../network';

const rules = compileRules(STANDARD_CONTENT);
const content = STANDARD_ELECTRIC;
const DT = 1 / 60;

function totalCharge(network: ElectricNetwork): number {
  let sum = 0;
  for (let i = 0; i < network.charge.length; i++) {
    if (Number.isNaN(network.held[i])) sum += network.charge[i];
  }
  return sum;
}

/** Charge and energy in the network now, against what crossed its boundary since it began. */
function books(network: ElectricNetwork, charge0: number, energy0: number) {
  const { ledger } = network;
  return {
    charge: totalCharge(network) - charge0 - ledger.sourceCharge,
    energy:
      storedEnergy(network) +
      ledger.joule +
      ledger.arc +
      ledger.arcToMedium -
      energy0 -
      ledger.sourceWork,
  };
}

function charged(capacitances: number[], volts: number[]): ElectricNetwork {
  const network = createNetwork(capacitances.length);
  capacitances.forEach((c, i) => {
    network.capacitance[i] = c;
    network.charge[i] = c * volts[i];
  });
  return network;
}

describe('conductors', () => {
  it('a body conducts through what it holds: wet wood by its water, frozen wet wood hardly', () => {
    const at = (temperature: number, water: number) =>
      createBody(rules, {
        parts: [
          { substance: 'wood', mass: 1 },
          { substance: 'water', mass: water },
        ],
        temperature,
      });
    const dry = bodyConductivity(rules, content, at(293, 0));
    const wet = bodyConductivity(rules, content, at(293, 0.5));
    const frozen = bodyConductivity(rules, content, at(260, 0.5));
    expect(dry).toBeCloseTo(1e-14, 20);
    // Half the volume is water at 5e-3 S/m
    expect(wet).toBeGreaterThan(1e-3);
    expect(wet).toBeLessThan(5e-3);
    expect(frozen / wet).toBeLessThan(1e-3);
  });

  it('capacitance is that of the sphere of the body’s volume', () => {
    const block = createBody(rules, {
      parts: [{ substance: 'iron', mass: 7870 }],
      temperature: 293,
    });
    // 1 m³: r = 0.62 m, 4πε₀r = 69 pF
    expect(bodyCapacitance(block)).toBeCloseTo(6.9e-11, 12);
  });

  it('a contact’s heat lands on the side with the resistance', () => {
    const iron = createBody(rules, { parts: [{ substance: 'iron', mass: 1 }], temperature: 293 });
    const stick = createBody(rules, {
      parts: [
        { substance: 'wood', mass: 1 },
        { substance: 'water', mass: 0.5 },
      ],
      temperature: 293,
    });
    const link = electricContact(
      content,
      iron,
      bodyConductivity(rules, content, iron),
      stick,
      bodyConductivity(rules, content, stick),
      { share: 1 / 6 },
    );
    expect(link.conductance).toBeGreaterThan(0);
    expect(link.shareA).toBeLessThan(1e-6);
  });

  it('a water layer conducts in proportion to its depth', () => {
    expect(layerConductance(5e-3, 0.002, 0.2, 0.2)).toBeCloseTo(1e-5, 12);
    expect(layerConductance(5e-3, 0.004, 0.2, 0.2)).toBeCloseTo(2e-5, 12);
  });
});

describe('network', () => {
  it('two bodies joined by a wet stick share their charge and lose the energy the formula says', () => {
    const c = [1e-10, 3e-10];
    const network = charged(c, [1e5, 0]);
    const q0 = totalCharge(network);
    const e0 = storedEnergy(network);
    const edges: ElectricEdge[] = [{ a: 0, b: 1, conductance: 1e-6, shareA: 0.5 }];
    for (let i = 0; i < 60; i++) stepNetwork(network, content, edges, [], DT);
    expect(potential(network, 0)).toBeCloseTo(potential(network, 1), 3);
    expect(potential(network, 0)).toBeCloseTo(2.5e4, 3);
    const loss = ((0.5 * (c[0] * c[1])) / (c[0] + c[1])) * 1e10;
    expect(network.ledger.joule).toBeCloseTo(loss, 12);
    const { charge, energy } = books(network, q0, e0);
    expect(Math.abs(charge)).toBeLessThan(1e-20);
    expect(Math.abs(energy)).toBeLessThan(1e-12 * e0);
  });

  it('metal is one conductor at one potential, and conserves charge to the bit', () => {
    const c = [1e-12, 2e-12, 5e-12];
    const network = charged(c, [3e4, -1e4, 0]);
    const q0 = totalCharge(network);
    const e0 = storedEnergy(network);
    const edges: ElectricEdge[] = [
      { a: 0, b: 1, conductance: 1e5, shareA: 0.5 },
      { a: 1, b: 2, conductance: 1e5, shareA: 0.5 },
    ];
    stepNetwork(network, content, edges, [], DT);
    const v = potential(network, 0);
    expect(potential(network, 1)).toBeCloseTo(v, 9);
    expect(potential(network, 2)).toBeCloseTo(v, 9);
    expect(v).toBeCloseTo(q0 / 8e-12, 6);
    const { charge, energy } = books(network, q0, e0);
    expect(Math.abs(charge)).toBeLessThan(1e-24);
    expect(Math.abs(energy)).toBeLessThan(1e-12 * e0);
  });

  it('a slow leak decays as RC', () => {
    // C = 100 pF through 10 GΩ (dry-ish wood) to the ground: τ = 1 s
    const network = charged([1e-10, 1], [1e4, 0]);
    hold(network, 1, 0);
    const edges: ElectricEdge[] = [{ a: 0, b: 1, conductance: 1e-10, shareA: 1 }];
    const steps = 600;
    for (let i = 0; i < steps; i++) stepNetwork(network, content, edges, [], 1 / steps);
    expect(potential(network, 0) / 1e4).toBeCloseTo(Math.exp(-1), 3);
  });

  it('a source driving through a wet path to the ground heats it at V²G', () => {
    // node 0: the source at 1 kV; node 1: a wet body; node 2: the ground
    const network = createNetwork(3);
    network.capacitance[1] = 1e-10;
    hold(network, 0, 1000);
    hold(network, 2, 0);
    const g = 1e-3;
    const edges: ElectricEdge[] = [
      { a: 0, b: 1, conductance: g, shareA: 0 },
      { a: 1, b: 2, conductance: g, shareA: 1 },
    ];
    for (let i = 0; i < 10; i++) stepNetwork(network, content, edges, [], DT);
    const step = stepNetwork(network, content, edges, [], DT);
    expect(potential(network, 1)).toBeCloseTo(500, 6);
    expect(step.current[0]).toBeCloseTo(0.5, 9);
    // 500 V across each half: 250 W into the body
    expect(network.heat[1] / DT).toBeCloseTo(500, 6);
    const { charge, energy } = books(network, 0, 0);
    expect(Math.abs(charge)).toBeLessThan(1e-15);
    expect(Math.abs(energy)).toBeLessThan(1e-9);
  });

  it('a charged body arcs to the ground once the field breaks the air down, then the arc goes out', () => {
    const c = 1e-10;
    const network = charged([c, 1], [5e4, 0]);
    hold(network, 1, 0);
    const q0 = totalCharge(network);
    const e0 = storedEnergy(network);
    const gap: ElectricGap = { a: 0, b: 1, distance: 0.05, burning: false };
    // 50 kV over 5 cm is 1 MV/m: below breakdown
    stepNetwork(network, content, [], [gap], DT);
    expect(gap.burning).toBe(false);
    expect(potential(network, 0)).toBe(5e4);
    gap.distance = 0.01;
    const step = stepNetwork(network, content, [], [gap], DT);
    expect(Math.abs(potential(network, 0))).toBeLessThan(1);
    expect(gap.burning).toBe(false);
    expect(step.arcToMedium).toBeCloseTo(0.9 * e0, 6);
    expect(network.ledger.arc).toBeCloseTo(0.1 * e0, 6);
    const { charge, energy } = books(network, q0, e0);
    expect(Math.abs(charge)).toBeLessThan(1e-18);
    expect(Math.abs(energy)).toBeLessThan(1e-9 * e0);
  });

  it('an arc fed by a source keeps burning', () => {
    const network = createNetwork(3);
    network.capacitance[1] = 1e-10;
    hold(network, 0, 1e5);
    hold(network, 2, 0);
    const edges: ElectricEdge[] = [{ a: 0, b: 1, conductance: 1e-2, shareA: 0 }];
    const gap: ElectricGap = { a: 1, b: 2, distance: 0.02, burning: false };
    // The first step charges the body; the field it then stands at strikes the arc
    stepNetwork(network, content, edges, [gap], DT);
    expect(gap.burning).toBe(false);
    for (let i = 0; i < 5; i++) {
      stepNetwork(network, content, edges, [gap], DT);
      expect(gap.burning).toBe(true);
    }
    // Nearly all of the source's voltage across its own resistance: ~1 kA
    const step = stepNetwork(network, content, edges, [gap], DT);
    expect(step.gapCurrent[0]).toBeGreaterThan(900);
    const { energy } = books(network, 0, 0);
    expect(Math.abs(energy) / network.ledger.sourceWork).toBeLessThan(1e-12);
  });

  it('a source takes over a node’s charge and gives it back on release', () => {
    const network = charged([1e-10], [1e3]);
    hold(network, 0, 2e3);
    release(network, 0);
    expect(potential(network, 0)).toBeCloseTo(2e3, 9);
    const { charge, energy } = books(network, 1e-7, 0.5 * 1e-10 * 1e6);
    expect(Math.abs(charge)).toBeLessThan(1e-20);
    expect(Math.abs(energy)).toBeLessThan(1e-15);
  });
});
