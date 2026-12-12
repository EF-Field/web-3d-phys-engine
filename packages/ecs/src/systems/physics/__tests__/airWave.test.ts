import { Physics } from '@physics';
import { describe, expect, it } from 'vitest';
import { AirWaveComponent } from '../../../components/physics/AirWaveComponent';
import { airWaveOf } from '../../../entities/areaEffects/airWave';
import { airWaveAt, airWaveTube, type GroundCast, stepAirWave } from '../airWave';

const STILL: Physics.Vec3 = [0, 0, 0];
const NO_GROUND: GroundCast = () => undefined;
// A flat ground at y = 0
const FLOOR: GroundCast = (origin, direction, distance) => {
  if (!(direction[1] < 0)) return undefined;
  const t = origin[1] / -direction[1];
  if (t > distance) return undefined;
  return {
    point: [origin[0] + t * direction[0], 0, origin[2] + t * direction[2]],
    normal: [0, 1, 0],
    distance: t,
  };
};

function wave(velocity: Physics.Vec3, radius = 0.25): AirWaveComponent {
  const arc = [-1, 0, 0, 0, 0, 0.3, 1, 0, 0];
  const mass = Physics.Fluid.Puff.mass(Physics.const.AIR_DENSITY, radius, 2 * Math.hypot(1, 0.3));
  return new AirWaveComponent({ arc, radius, velocity, endSpeed: 1, restitution: 0.5, mass });
}

describe('an air wave', () => {
  it('is thrown as thick as the momentum of its sweep at its speed', () => {
    const props = airWaveOf([0, 0, 0, 2, 0, 0], [0, 0, 6], 12, 1, 0.5)!;
    expect(props.velocity).toEqual([0, 0, 12]);
    const mass = Physics.Fluid.Puff.mass(Physics.const.AIR_DENSITY, props.radius, 2);
    expect(mass * 12).toBeCloseTo(6, 9);
    expect(airWaveOf([0, 0, 0, 2, 0, 0], [0, 0, 0], 12, 1, 0.5)).toBeUndefined();
  });

  it('hands the air the momentum it loses', () => {
    const w = wave([0, 0, 12]);
    const before = w.mass * 12;
    stepAirWave(w, [0, 2, 0], STILL, 1 / 60, NO_GROUND);
    expect(w.mass * w.velocity[2] + w.shed[2]).toBeCloseTo(before, 9);
    expect(w.shed[2]).toBeGreaterThan(0);
  });

  it('has the closed form lifetime left as it flies', () => {
    const w = wave([0, 0, 12]);
    const start = Physics.Fluid.Puff.reach(w.radius, 12, 1).seconds;
    let flown = 0;
    let left = start;
    while (left > 0.5) {
      left = stepAirWave(w, [0, 2, 0], STILL, 1 / 120, NO_GROUND).seconds;
      flown += 1 / 120;
    }
    expect(flown + left).toBeCloseTo(start, 1);
  });

  it('turns back off the ground, the energy it loses going into the ground', () => {
    const w = wave([0, -10, 5]);
    const energyBefore = 0.5 * w.mass * 125;
    const step = stepAirWave(w, [0, 0.3, 0], STILL, 1 / 30, FLOOR);
    expect(step.impact).toBeDefined();
    expect(w.velocity[1]).toBeGreaterThan(0);
    expect(w.bounced).toBe(1);
    const energyAfter = 0.5 * w.mass * Math.hypot(...w.velocity) ** 2;
    // Within the step's drag: the meeting's loss is the normal motion's share it did not return
    expect(energyAfter + step.impact!.energy).toBeLessThan(energyBefore);
    expect(step.moved[1]).toBeGreaterThanOrEqual(-0.3);
  });

  it('moves the air within its tube at its velocity, and none outside', () => {
    const w = wave([0, 0, 12]);
    expect(airWaveAt(w, [0, 2, 0], [0.5, 2.1, 0.15])).toEqual([0, 0, 12]);
    expect(airWaveAt(w, [0, 2, 0], [0, 3, 0])).toBeUndefined();
    expect(airWaveTube(w, [0, 2, 0])).toHaveLength(2);
  });

  it('stays finite where it stands still in its air, sits on the ground or has repeated points', () => {
    const at = (w: AirWaveComponent, flow: Physics.Vec3, ground: GroundCast) => {
      const { moved, seconds, impact } = stepAirWave(w, [0, 0.1, 0], flow, 1 / 60, ground);
      return [...moved, seconds, ...w.velocity, w.radius, ...w.shed, impact?.energy ?? 0];
    };
    const resting = wave([0, 0, 0]);
    const carried = wave([3, 0, 0]);
    const repeated = new AirWaveComponent({
      arc: [0, 0, 0, 0, 0, 0, 1, 0, 0],
      radius: 0.2,
      velocity: [0, -4, 2],
      endSpeed: 1,
      restitution: 0.5,
      mass: 0.1,
    });
    for (const value of [
      ...at(resting, STILL, FLOOR),
      ...at(carried, [3, 0, 0], FLOOR),
      ...at(repeated, STILL, FLOOR),
    ])
      expect(Number.isFinite(value)).toBe(true);
    for (const value of Array.from(airWaveAt(repeated, [0, 0.1, 0], [0, 0.1, 0]) ?? []))
      expect(Number.isFinite(value)).toBe(true);
  });
});
