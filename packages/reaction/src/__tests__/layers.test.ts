import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../content/standard';
import { createBody, type Body } from '../core/body';
import { conductThrough } from '../core/contact';
import { layerBody, layerLinks, layerThicknesses } from '../core/layers';
import { createAir } from '../core/medium';
import { compileRules } from '../core/rules';
import { stepBody } from '../core/step';

const rules = compileRules(STANDARD_CONTENT);

/**
 * Seconds a slab's heated face takes to cross `target`, by a fine conduction solution: the
 * face exchanges with a bath, the back is insulated.
 */
function reference(
  body: Body,
  depth: number,
  exchange: number,
  bath: number,
  target: number,
): number {
  const cells = 200;
  const dx = depth / cells;
  const k = body.conductivity;
  const volumetric = body.heatCapacity / body.volume;
  const dt = (0.2 * dx * dx * volumetric) / k;
  let T = new Float64Array(cells).fill(body.temperature);
  const cooling = target < body.temperature;
  for (let t = 0; t < 3600; t += dt) {
    const face = (exchange * bath + ((2 * k) / dx) * T[0]) / (exchange + (2 * k) / dx);
    if (cooling ? face <= target : face >= target) return t;
    const next = T.slice();
    next[0] += (dt / (volumetric * dx)) * (exchange * (bath - face) - (k * (T[0] - T[1])) / dx);
    for (let i = 1; i < cells - 1; i++) {
      next[i] += ((k * dt) / (volumetric * dx * dx)) * (T[i - 1] - 2 * T[i] + T[i + 1]);
    }
    next[cells - 1] += ((k * dt) / (volumetric * dx * dx)) * (T[cells - 2] - T[cells - 1]);
    T = next;
  }
  return Infinity;
}

/** Seconds the body's surface takes to cross `target` in a bath, layered or as one lump. */
function quench(
  layers: Body[],
  exchange: number,
  bath: number,
  target: number,
  layered: boolean,
): number {
  const medium = createAir(rules.substances.length);
  medium.temperature = bath;
  medium.surroundings = bath;
  const cooling = target < layers[0].temperature;
  const dt = 0.02;
  for (let t = 0; t < 3600; t += dt) {
    if (layered) layerBody(rules, layers, exchange);
    const surface = layers[0].temperature;
    if (cooling ? surface <= target : surface >= target) return t;
    stepBody(
      rules,
      layers[0],
      medium,
      [{ kind: 'bath', temperature: bath, conductance: exchange }],
      dt,
    );
    conductThrough(rules, layerLinks(layers), dt);
  }
  return Infinity;
}

describe('layer thicknesses', () => {
  it('leaves a thin body one layer', () => {
    // A leaf: 0.2 mm of wood in still air
    expect(layerThicknesses(2e-4, 0.15, 10)).toEqual([2e-4]);
  });

  it('gives a thick body a first layer the exchange sets and thicker ones down to its depth', () => {
    const thicknesses = layerThicknesses(0.02, 0.15, 40);
    expect(thicknesses).toHaveLength(4);
    expect(thicknesses[0]).toBeCloseTo((0.1 * 0.15) / 40, 12);
    expect(thicknesses.reduce((sum, value) => sum + value, 0)).toBeCloseTo(0.02, 12);
    for (let i = 1; i < 4; i++) expect(thicknesses[i]).toBeGreaterThan(thicknesses[i - 1]);
  });
});

describe('a thick body in layers', () => {
  const iron = () =>
    createBody(rules, { parts: [{ substance: 'iron', mass: 1 }], temperature: 900 });

  it('keeps its matter and heat however the layers are cut', () => {
    const layers = [iron()];
    const { mass, enthalpy, area } = layers[0];
    for (const exchange of [5000, 200, 20000, 1]) {
      layerBody(rules, layers, exchange);
      expect(layers.reduce((sum, layer) => sum + layer.mass, 0)).toBeCloseTo(mass, 12);
      expect(layers.reduce((sum, layer) => sum + layer.enthalpy, 0)).toBeCloseTo(enthalpy, 6);
      expect(layers[0].area).toBeCloseTo(area, 9);
    }
    // In still air heat crosses the iron far faster than it leaves: one layer again
    expect(layers).toHaveLength(1);
    expect(layers[0].thickness).toBeUndefined();
  });

  it('cools at its surface as fast as conduction from its inside lets it', () => {
    // Hot iron in boiling water: the surface is held up by the heat coming from the middle
    const whole = iron();
    const expected = reference(whole, whole.volume / whole.area, 5000, 373.15, 400);
    const layered = quench([iron()], 5000, 373.15, 400, true);
    const lumped = quench([iron()], 5000, 373.15, 400, false);
    expect(layered / expected).toBeGreaterThan(0.85);
    expect(layered / expected).toBeLessThan(1.15);
    expect(Math.abs(lumped / expected - 1)).toBeGreaterThan(Math.abs(layered / expected - 1));
  });

  it('heats at its surface long before its middle', () => {
    // A block of ice in warm water: the surface is at the melting point within seconds
    const ice = () =>
      createBody(rules, { parts: [{ substance: 'water', mass: 0.5 }], temperature: 253.15 });
    const whole = ice();
    const expected = reference(whole, whole.volume / whole.area, 500, 300, 273);
    const layers = [ice()];
    const layered = quench(layers, 500, 300, 273, true);
    const lumped = quench([ice()], 500, 300, 273, false);
    expect(layered / expected).toBeGreaterThan(0.7);
    expect(layered / expected).toBeLessThan(1.3);
    expect(lumped / expected).toBeGreaterThan(3);
    expect(layers[layers.length - 1].temperature).toBeLessThan(255);
  });
});
