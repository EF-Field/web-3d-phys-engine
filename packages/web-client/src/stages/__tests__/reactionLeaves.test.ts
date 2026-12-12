import { airFlowDensity, airFlowVelocity } from '@ecs/systems/physics/airFlow';
import { STANDARD_CONTENT } from '@reaction/content/standard';
import { compileRules } from '@reaction/core/rules';
import { createAirGrid, settleAir } from '@reaction/air/air';
import { airDensityAt, airVelocityAt, pushAir } from '@reaction/air/momentum';
import { advanceAir } from '@reaction/air/step';
import type { vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { airFlowOf } from '@reaction/ecs/worldFlow';

describe('the reaction air as the props read it', () => {
  it('is the air the reaction engine reads, at every point, in world units', () => {
    const rules = compileRules(STANDARD_CONTENT);
    const air = createAirGrid(rules, {
      size: [10, 6, 8],
      cellSize: 0.05,
      origin: [-0.2, 0, -0.1],
      atmosphere: {
        temperature: 293.15,
        pressure: 101325,
        composition: { nitrogen: 0.79, oxygen: 0.21 },
      },
      open: { sides: true, top: true },
    });
    settleAir(rules, air);
    air.wind = [0.5, 0, 0.2];
    pushAir(air, [
      {
        shape: { kind: 'box', center: [0.05, 0.12, 0.1], size: [0.15, 0.1, 0.15] },
        impulse: [0.004, 0.002, -0.001],
      },
    ]);
    for (let i = 0; i < 10; i++) advanceAir(rules, air, 1 / 60);
    const unit = 3;
    const offset: [number, number, number] = [0.4, -0.7, 1.1];
    const flow = airFlowOf(air, { unit, offset });
    const out = [0, 0, 0] as unknown as vec3;
    let moving = 0;
    for (let i = 0; i < 400; i++) {
      // Inside the grid and beyond it, never on a face of its bounds, where the two sides differ
      const p: [number, number, number] = [
        -0.3 + 0.75 * ((i * Math.SQRT2) % 1),
        -0.05 + 0.4 * ((i * Math.PI) % 1),
        -0.2 + 0.6 * ((i * Math.E) % 1),
      ];
      const expected = airVelocityAt(air, p);
      const world = p.map((v, a) => offset[a] + v * unit);
      airFlowVelocity(out, flow, world);
      for (let a = 0; a < 3; a++) expect(out[a]).toBeCloseTo(expected[a] * unit, 9);
      expect(airFlowDensity(flow, world)).toBeCloseTo(airDensityAt(air, p), 9);
      if (Math.abs(expected[1]) > 1e-3) moving++;
    }
    expect(moving).toBeGreaterThan(10);
  });
});
