import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../../content/standard';
import { createBody } from '../../core/body';
import { compileRules } from '../../core/rules';
import { bodyConductivity } from '../conductors';
import { STANDARD_ELECTRIC } from '../content';
import { cellCapacitance, layerEdges, standingEdges, type ConductingLayer } from '../layer';
import { createNetwork, hold, stepNetwork, storedEnergy } from '../network';

const rules = compileRules(STANDARD_CONTENT);
const content = STANDARD_ELECTRIC;
const water = rules.substance('water');
const DT = 1 / 60;
const CELL = 0.2;

/** A strip of cells under `depth` m of water each, frozen where asked. */
function strip(depths: number[], frozen = false): ConductingLayer {
  const mass = depths.map((d) => d * CELL * CELL * 1000);
  return {
    grid: { width: depths.length, height: 1, cellSize: CELL },
    substance: water,
    liquid: Float64Array.from(frozen ? depths.map(() => 0) : mass),
    solid: Float64Array.from(frozen ? mass : depths.map(() => 0)),
  };
}

/**
 * A source at 1 kV on the first cell, the earth held at 0 V on the last: current along the
 * strip, the heat each cell took and the books.
 */
function drive(layer: ConductingLayer) {
  const cells = layer.grid.width;
  const network = createNetwork(cells + 2);
  const source = cells;
  const earth = cells + 1;
  for (let i = 0; i < cells; i++) network.capacitance[i] = cellCapacitance(layer, 0.1, 10);
  hold(network, source, 1000);
  hold(network, earth, 0);
  const edges = [
    ...layerEdges(content, layer, 0),
    { a: source, b: 0, conductance: 1, shareA: 0 },
    { a: cells - 1, b: earth, conductance: 1, shareA: 1 },
  ];
  let step = stepNetwork(network, content, edges, [], DT);
  for (let i = 0; i < 5; i++) step = stepNetwork(network, content, edges, [], DT);
  const { ledger } = network;
  const balance = ledger.sourceWork - storedEnergy(network) - ledger.joule;
  return { current: step.current[edges.length - 2], heat: network.heat, balance, ledger };
}

describe('layer', () => {
  it('a strip of water conducts as its sheets in series, and heats every cell alike', () => {
    // 5 mm of water at 5e-3 S/m: 2.5e-5 S per square; 4 squares between the first and last
    // cells' centres
    const { current, heat, balance, ledger } = drive(strip([0.005, 0.005, 0.005, 0.005, 0.005]));
    expect(current).toBeCloseTo((1000 * 2.5e-5) / 4, 9);
    for (let i = 1; i < 4; i++) expect(heat[i]).toBeCloseTo(heat[2], 12);
    expect(Math.abs(balance) / ledger.sourceWork).toBeLessThan(1e-12);
  });

  it('ice and a dry cell break the circuit', () => {
    const frozen = drive(strip([0.005, 0.005, 0.005], true)).current;
    const wet = drive(strip([0.005, 0.005, 0.005])).current;
    expect(frozen / wet).toBeLessThan(1e-4);
    expect(drive(strip([0.005, 0, 0.005])).current).toBe(0);
  });

  it('a wet layer leaks to the earth through the ground under it', () => {
    const layer = strip([0.005]);
    const edges = layerEdges(content, layer, 0, { node: 1, substance: 'stone', depth: 0.1 });
    // 1e-4 S/m over 0.04 m² across 0.1 m
    expect(edges).toHaveLength(1);
    expect(edges[0].conductance).toBeCloseTo(4e-5, 12);
  });

  it('an iron bar standing in a puddle joins it, and its heat lands in the water', () => {
    const layer = strip([0.01, 0.01]);
    const bar = createBody(rules, { parts: [{ substance: 'iron', mass: 2 }], temperature: 293 });
    const edges = standingEdges(content, bar, bodyConductivity(rules, content, bar), 2, layer, 0, {
      cells: Int32Array.of(0, 1),
      shares: Float64Array.of(0.5, 0.5),
      area: 0.01,
    });
    expect(edges).toHaveLength(2);
    // Iron's bulk and the interface are far below a water cell's sheet
    expect(edges[0].conductance).toBeGreaterThan(1e3);
    expect(edges[0].shareA).toBeGreaterThan(0.4);
  });
});
