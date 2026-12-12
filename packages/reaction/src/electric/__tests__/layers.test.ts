import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../../content/standard';
import { createBody } from '../../core/body';
import { layerBody, wholeExtent } from '../../core/layers';
import { compileRules } from '../../core/rules';
import { bodyCapacitance, bodyConductivity, layersConductivity } from '../conductors';
import { STANDARD_ELECTRIC } from '../content';

const rules = compileRules(STANDARD_CONTENT);

// The bench's wet twig: 20 g of wood that took up 5 g of water
function wetTwig() {
  return createBody(rules, {
    parts: [
      { substance: 'wood', mass: 0.02 },
      { substance: 'water', mass: 5e-3 },
    ],
    temperature: 293.15,
    area: 1.2e-2,
  });
}

describe('a layered body as one conductor', () => {
  it('conducts and holds charge as it did before it was cut', () => {
    const whole = wetTwig();
    const layers = [wetTwig()];
    // A surface exchange that cuts it into several layers
    layerBody(rules, layers, 200);
    expect(layers.length).toBeGreaterThan(1);

    const before = bodyConductivity(rules, STANDARD_ELECTRIC, whole);
    expect(before).toBeGreaterThan(1e-4);
    expect(layersConductivity(rules, STANDARD_ELECTRIC, layers) / before).toBeCloseTo(1, 9);
    const extent = wholeExtent(layers);
    expect(extent.volume / whole.volume).toBeCloseTo(1, 9);
    expect(extent.area / whole.area).toBeCloseTo(1, 9);
    expect(bodyCapacitance(extent) / bodyCapacitance(whole)).toBeCloseTo(1, 9);
  });
});
