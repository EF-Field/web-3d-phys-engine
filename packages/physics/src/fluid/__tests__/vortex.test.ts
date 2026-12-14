import { vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { circulation, liftCoefficient, STALL } from '../plate';
import { addSegmentVelocity, loopCirculation, peakSpeed, ringEnergy, spreadCore } from '../vortex';

describe('a vortex line', () => {
  it('is a long straight line’s Γ/(2πd) away from its core, right-handed', () => {
    const out = addSegmentVelocity(vec3.create(), [1, 0, 0], [0, 0, -1e4], [0, 0, 1e4], 2, 0.01);
    expect(out[1]).toBeCloseTo(2 / (2 * Math.PI) / (1 + 1e-4), 6);
    expect(out[0]).toBeCloseTo(0, 9);
    expect(out[2]).toBeCloseTo(0, 9);
  });

  it('turns fastest at its core’s edge, as fast as peakSpeed says', () => {
    const core = 0.1;
    const at = (d: number) =>
      addSegmentVelocity(vec3.create(), [d, 0, 0], [0, 0, -1e4], [0, 0, 1e4], 1, core)[1];
    expect(at(core)).toBeCloseTo(peakSpeed(1, core), 6);
    expect(at(0.5 * core)).toBeLessThan(at(core));
    expect(at(2 * core)).toBeLessThan(at(core));
  });

  it('closed about a square carries the impulse it is given along its plane’s normal', () => {
    const area: [number, number, number] = [0, 0, 0.25];
    const circulation = loopCirculation([0.3, 0, 0.06], area, 1.2);
    expect(1.2 * circulation * 0.25).toBeCloseTo(0.06, 12);
  });

  it('closed in a ring holds Kelvin’s energy, which runs out as its core spreads over it', () => {
    expect(ringEnergy(1.2, 2, 0.5, 0.01)).toBeCloseTo(
      0.5 * 1.2 * 4 * 0.5 * (Math.log(400) - 1.75),
      12,
    );
    expect(ringEnergy(1.2, 2, 0.5, 0.1)).toBeLessThan(ringEnergy(1.2, 2, 0.5, 0.01));
    expect(ringEnergy(1.2, 2, 0.5, 0.8)).toBe(0);
    expect(ringEnergy(1.2, 2, 0.5, 0)).toBe(0);
  });

  it('spreads its core by the viscosity and its own turbulence', () => {
    expect(spreadCore(0.05, 0, 0, 10)).toBe(0.05);
    // The mixing length's: 4·ν_t·t with ν_t = κ²·Γ/(4π)
    expect(spreadCore(0, 2, 0, 3) ** 2).toBeCloseTo((0.41 ** 2 * 2 * 3) / Math.PI, 12);
    expect(spreadCore(0.05, 2, 1.5e-5, 1)).toBeGreaterThan(spreadCore(0.05, 1, 1.5e-5, 1));
  });
});

describe('a plate’s lift', () => {
  it('goes as 2π·sin α while the flow holds, then drops to the separated sin 2α', () => {
    expect(liftCoefficient(Math.sin(0.05))).toBeCloseTo(2 * Math.PI * Math.sin(0.05), 12);
    expect(liftCoefficient(-Math.sin(0.05))).toBeCloseTo(2 * Math.PI * Math.sin(0.05), 12);
    expect(liftCoefficient(Math.sin(STALL + 0.01))).toBeLessThan(liftCoefficient(Math.sin(STALL)));
    expect(liftCoefficient(1)).toBeCloseTo(0, 12);
    expect(liftCoefficient(0)).toBe(0);
  });

  it('binds Kutta–Joukowski’s circulation, ½·c·U·C_L', () => {
    expect(circulation(0.1, 20, Math.sin(0.1))).toBeCloseTo(
      0.5 * 0.1 * 20 * liftCoefficient(Math.sin(0.1)),
      12,
    );
  });
});
