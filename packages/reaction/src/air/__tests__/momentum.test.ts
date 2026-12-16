import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../../content/standard';
import { dragForce, sweepImpulse } from '../../core/drag';
import { compileRules } from '../../core/rules';
import { createAirGrid, settleAir } from '../air';
import { airDensityAt, airVelocityAt, gatherPushes, pushAir } from '../momentum';
import { advanceAir } from '../step';

const rules = compileRules(STANDARD_CONTENT);

function room() {
  const air = createAirGrid(rules, {
    size: [12, 8, 12],
    cellSize: 0.1,
    atmosphere: {
      temperature: 293.15,
      pressure: 101325,
      composition: { nitrogen: 0.79, oxygen: 0.21 },
    },
    open: { sides: true, top: true },
  });
  settleAir(rules, air);
  return air;
}

function momentum(air: ReturnType<typeof room>): number[] {
  const { nx, ny, nz, cellSize } = air;
  const total = [0, 0, 0];
  const volume = cellSize ** 3;
  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const mass = air.density[x + nx * (y + ny * z)] * volume;
        const at = airVelocityAt(air, [
          (x + 0.5) * cellSize,
          (y + 0.5) * cellSize,
          (z + 0.5) * cellSize,
        ]);
        for (let a = 0; a < 3; a++) total[a] += mass * at[a];
      }
    }
  }
  return total;
}

describe('the air pushed', () => {
  it('gives every cell it covers whole the same velocity, however thin its air', () => {
    const air = room();
    const thin = 5 + 12 * (2 + 8 * 5);
    for (const s of air.gases) air.masses[s * air.cells + thin] *= 0.1;
    air.enthalpy[thin] *= 0.1;
    settleAir(rules, air);
    const box = {
      kind: 'box' as const,
      center: [0.6, 0.25, 0.6] as [number, number, number],
      size: [0.2, 0.1, 0.2] as [number, number, number],
    };
    const { gained } = gatherPushes(air, [{ shape: box, impulse: [1e-3, 0, 0] }]);
    const thick = 6 + 12 * (2 + 8 * 6);
    expect(gained[thin]).toBeGreaterThan(0);
    expect(gained[thin]).toBeCloseTo(gained[thick], 12);
  });

  it('gains the impulse it is given, where it is given', () => {
    const air = room();
    pushAir(air, [
      {
        shape: { kind: 'box', center: [0.6, 0.4, 0.6], size: [0.3, 0.2, 0.3] },
        impulse: [0.02, 0.01, 0],
      },
    ]);
    const total = momentum(air);
    expect(total[0]).toBeCloseTo(0.02, 3);
    expect(total[1]).toBeCloseTo(0.01, 3);
    expect(total[2]).toBeCloseTo(0, 6);
    expect(airVelocityAt(air, [0.6, 0.4, 0.6])[0]).toBeGreaterThan(0.5);
    expect(Math.abs(airVelocityAt(air, [0.15, 0.4, 0.15])[0])).toBeLessThan(1e-9);
  });

  it('gives a box thinner than a cell the same impulse', () => {
    const air = room();
    pushAir(air, [
      {
        shape: { kind: 'box', center: [0.6, 0.4, 0.6], size: [0.01, 0.3, 0.3] },
        impulse: [0.02, 0, 0],
      },
    ]);
    expect(momentum(air)[0]).toBeCloseTo(0.02, 3);
  });

  it('turns a push into a flow that closes on itself', () => {
    const air = room();
    pushAir(air, [
      {
        shape: { kind: 'box', center: [0.6, 0.4, 0.6], size: [0.2, 0.2, 0.2] },
        impulse: [0.03, 0, 0],
      },
    ]);
    for (let i = 0; i < 6; i++) advanceAir(rules, air, 1 / 60);
    // Ahead the air still moves on; beside the push it comes back to fill in behind
    expect(airVelocityAt(air, [0.75, 0.4, 0.6])[0]).toBeGreaterThan(0.1);
    expect(airVelocityAt(air, [0.6, 0.4, 0.9])[0]).toBeLessThan(0);
    for (const value of air.temperature) expect(value).toBeGreaterThan(280);
  });

  it('is dragged toward a body’s velocity and never past it, however often on a stale wind', () => {
    const air = room();
    air.u.fill(40);
    const shape = {
      kind: 'box' as const,
      center: [0.6, 0.4, 0.6] as [number, number, number],
      size: [0.4, 0.8, 0.4] as [number, number, number],
    };
    let last = 40;
    for (let i = 0; i < 4; i++) {
      // Each sized for the wind of 40 m/s that is no longer there
      pushAir(air, [{ shape, toward: [3, 0, 0], taken: 0.6 }]);
      const now = airVelocityAt(air, [0.6, 0.4, 0.6])[0];
      expect(now).toBeCloseTo(3 + 0.4 * (last - 3), 6);
      last = now;
    }
    // Two in one go as one after the other
    const once = room();
    once.u.fill(40);
    const drag = { shape, toward: [3, 0, 0] as [number, number, number], taken: 0.6 };
    pushAir(once, [drag, drag, drag, drag]);
    expect(airVelocityAt(once, [0.6, 0.4, 0.6])[0]).toBeCloseTo(last, 6);
    expect(airVelocityAt(air, [0.1, 0.4, 0.1])[0]).toBeCloseTo(40, 6);
  });

  it('reads the wind beyond the grid', () => {
    const air = room();
    air.wind = [2, 0, 0];
    expect(airVelocityAt(air, [-1, 0.4, 0.6])).toEqual([2, 0, 0]);
    expect(airDensityAt(air, [-1, 0.4, 0.6])).toBeCloseTo(1.2, 1);
  });
});

describe('drag', () => {
  it('lifts a leaf in an updraught of a metre and a half a second', () => {
    // 0.3 g over 20 cm², flat to the flow
    const weight = 0.3e-3 * 9.81;
    expect(dragForce(1.2, 20e-4, 1.2, [0, 1.2, 0])[1]).toBeLessThan(weight);
    expect(dragForce(1.2, 20e-4, 1.2, [0, 1.6, 0])[1]).toBeGreaterThan(weight);
    expect(dragForce(1.2, 20e-4, 1.2, [0, -1.6, 0])[1]).toBeLessThan(0);
  });

  it('gives the air a blade sweeps its own speed times its share', () => {
    expect(sweepImpulse(1.2, 0.5, [10, 0, 0], 0.6)).toEqual([3.5999999999999996, 0, 0]);
  });
});

describe('the floor', () => {
  it('slows the air along it and leaves the air above alone', () => {
    const run = (groundDrag: number) => {
      const air = room();
      air.groundDrag = groundDrag;
      pushAir(air, [
        {
          shape: { kind: 'box', center: [0.6, 0.4, 0.6], size: [0.4, 0.8, 0.4] },
          impulse: [0.1, 0, 0],
        },
      ]);
      for (let i = 0; i < 30; i++) advanceAir(rules, air, 1 / 60);
      return [airVelocityAt(air, [0.7, 0.05, 0.6])[0], airVelocityAt(air, [0.7, 0.65, 0.6])[0]];
    };
    const [lowFree, highFree] = run(0);
    const [low, high] = run(0.5);
    expect(lowFree).toBeGreaterThan(0.05);
    expect(low).toBeLessThan(0.8 * lowFree);
    expect(Math.abs(high - highFree)).toBeLessThan(0.3 * Math.abs(highFree));
  });
});
