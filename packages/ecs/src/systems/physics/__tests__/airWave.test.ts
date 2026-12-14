import { Physics } from '@physics';
import { describe, expect, it } from 'vitest';
import { AirWaveComponent } from '../../../components/physics/AirWaveComponent';
import { AIR_BLADE, AIR_BLADE_END, airBladeOf } from '../../../entities/areaEffects/airWave';
import {
  airWaveSpent,
  airWaveTube,
  inAirWave,
  spendAirWave,
  stepAirWave,
  type TubeCast,
} from '../airWave';

const STILL: Physics.Vec3 = [0, 0, 0];
const NO_GROUND: TubeCast = () => undefined;
const ARC = [-1, 0, 0, -0.5, 0, 0.2, 0, 0, 0.3, 0.5, 0, 0.2, 1, 0, 0];

// A blade as an attack throws it about ARC, flying unit way `way`
function blade(way: Physics.Vec3 = [0, 0, 1]): AirWaveComponent {
  const props = airBladeOf(ARC, way, 'attack')!;
  const speed = Math.hypot(...props.velocity);
  return new AirWaveComponent({
    ...props,
    mass: (2 * props.energy) / (speed * speed),
    dragArea: 0.2,
  });
}

describe('an air blade', () => {
  it('is thrown as its tier throws it, a crescent thickest at its middle', () => {
    const props = airBladeOf(ARC, [0, 0, 1], 'skill')!;
    const length = 2 * (Math.hypot(0.5, 0.2) + Math.hypot(0.5, 0.1));
    expect(props.velocity).toEqual([0, 0, AIR_BLADE.skill.speed]);
    expect(props.energy).toBeCloseTo(AIR_BLADE.skill.energy * length, 9);
    expect(props.endEnergy).toBeCloseTo(AIR_BLADE_END * props.energy, 9);
    const radii = Array.from(props.radii);
    expect(radii[2]).toBeCloseTo(AIR_BLADE.skill.reach, 9);
    expect(radii[0]).toBeLessThan(radii[1]);
    expect(radii[4]).toBeLessThan(radii[3]);
    expect(radii[0]).toBeGreaterThan(0);
    expect(airBladeOf([0, 0, 0, 0, 0, 0], [0, 0, 1], 'attack')).toBeUndefined();
  });

  it('hands the air the momentum it loses, its energy going as its speed squared', () => {
    const w = blade();
    const before = w.mass * w.velocity[2];
    const thrown = w.energy;
    stepAirWave(w, STILL, 1 / 60, NO_GROUND);
    expect(w.mass * w.velocity[2] + w.shed[2]).toBeCloseTo(before, 9);
    expect(w.shed[2]).toBeGreaterThan(0);
    expect(w.energy).toBeCloseTo(0.5 * w.mass * w.velocity[2] ** 2, 6);
    expect(w.energy).toBeLessThan(thrown);
  });

  it('loses its energy the faster the faster it goes', () => {
    const lost = (speed: number) => {
      const w = blade();
      w.velocity = [0, 0, speed];
      w.energy = 0.5 * w.mass * speed * speed;
      const start = w.energy;
      stepAirWave(w, STILL, 1 / 60, NO_GROUND);
      return (start - w.energy) / start;
    };
    expect(lost(40)).toBeGreaterThan(lost(20));
  });

  it('falls apart once its energy is under its end, a finite way off', () => {
    const w = blade();
    let flown = 0;
    let t = 0;
    while (!airWaveSpent(w) && t < 10) {
      flown += Math.hypot(...stepAirWave(w, STILL, 1 / 60, NO_GROUND).moved);
      t += 1 / 60;
    }
    expect(airWaveSpent(w)).toBe(true);
    expect(t).toBeLessThan(10);
    // E falls as exp(−2·k·s) with k = ½ρ·C_dA / M: it ends where that is AIR_BLADE_END
    const k = Physics.Fluid.dragRate(Physics.const.AIR_DENSITY, w.dragArea, w.mass);
    expect(flown).toBeCloseTo(Math.log(1 / AIR_BLADE_END) / (2 * k), 0);
  });

  it('gives the ground all it has left where it meets it, and stops there', () => {
    const w = blade([0, -1, 0]);
    const energy = w.energy;
    const ground: TubeCast = (direction, distance) =>
      direction[1] < 0 && distance > 0.05
        ? { point: [0, 0, 0], normal: [0, 1, 0], distance: 0.05 }
        : undefined;
    const step = stepAirWave(w, STILL, 1 / 30, ground);
    expect(step.impact).toBeDefined();
    expect(step.impact!.energy).toBeGreaterThan(0.9 * energy);
    expect(step.impact!.energy).toBeLessThanOrEqual(energy);
    expect(Math.hypot(...step.moved)).toBeCloseTo(0.05, 9);
    expect(airWaveSpent(w)).toBe(true);
  });

  it('keeps the speed of the energy it has left when it spends some', () => {
    const w = blade();
    const speed = w.velocity[2];
    spendAirWave(w, 0.75 * w.energy);
    expect(w.velocity[2]).toBeCloseTo(speed / 2, 9);
    spendAirWave(w, 2 * w.energy);
    expect(w.energy).toBe(0);
    expect(w.velocity[2]).toBe(0);
  });

  it('holds the air of all it swept over its last step, and none beside', () => {
    const w = blade();
    w.moved = [0, 0, 0.5];
    const anchor: Physics.Vec3 = [0, 1, 0.5];
    // Where it is, halfway back along its step, and in front of where it started
    expect(inAirWave(w, anchor, [0, 1, 0.8])).toBe(true);
    expect(inAirWave(w, anchor, [0, 1, 0.55])).toBe(true);
    expect(inAirWave(w, anchor, [0, 1, 0.2])).toBe(false);
    expect(inAirWave(w, anchor, [0, 2, 0.8])).toBe(false);
    expect(airWaveTube(w, anchor)).toHaveLength(4);
  });

  it('stays finite where it stands still in its air or has repeated points', () => {
    const resting = blade();
    resting.velocity = [0, 0, 0];
    const repeated = new AirWaveComponent({
      arc: [0, 0, 0, 0, 0, 0, 1, 0, 0],
      radii: [0.1, 0.1, 0.1],
      velocity: [0, -4, 2],
      energy: 5,
      endEnergy: 1,
      mass: 0.5,
      dragArea: 0.1,
    });
    for (const w of [resting, repeated]) {
      const { moved } = stepAirWave(w, [3, 0, 0], 1 / 60, NO_GROUND);
      for (const value of [...moved, ...w.velocity, ...w.shed, w.energy])
        expect(Number.isFinite(value)).toBe(true);
    }
  });
});
