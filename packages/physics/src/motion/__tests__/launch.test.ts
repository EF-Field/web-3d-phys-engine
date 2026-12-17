import { describe, expect, it } from 'vitest';
import { flyThroughAir } from '../../fluid/drag';
import { launch } from '../launch';

describe('launch', () => {
  it('lands the body where it is thrown at, at its speed along the ground', () => {
    const from = [0, 1.5, 0];
    const to = [6, 0, 8];
    const g = 9.81;
    const v = launch(from, to, 5, g)!;
    expect(Math.hypot(v[0], v[2])).toBeCloseTo(5);
    const t = 10 / 5;
    expect(from[0] + v[0] * t).toBeCloseTo(to[0]);
    expect(from[2] + v[2] * t).toBeCloseTo(to[2]);
    expect(from[1] + v[1] * t - 0.5 * g * t * t).toBeCloseTo(to[1]);
  });

  it('throws straight up with nothing between them along the ground', () => {
    expect(launch([0, 0, 0], [0, 3, 0], 4, 9.81)).toEqual([0, 4, 0]);
  });
});

describe('launch through air', () => {
  it('aims a throw through drag so it still lands where it is thrown at', () => {
    const from: [number, number, number] = [0, 1.5, 0];
    const to = [6, 0, 0];
    const rate = 0.05;
    const v = launch(from, to, 6, 9.81, rate)!;
    const position = [...from] as [number, number, number];
    const velocity = [...v] as [number, number, number];
    for (let i = 0; i < 1000; i++) flyThroughAir(position, velocity, [0, 0, 0], rate, 9.81, 1e-3);
    expect(position[0]).toBeCloseTo(6, 1);
    expect(position[1]).toBeCloseTo(0, 1);
  });

  it('aims a light body drag takes most of the speed of', () => {
    // A 10 cm cube of 50 kg/m³ thrown 8 m: it has to leave more than twice as fast as it crosses
    const from: [number, number, number] = [0, 1.5, 0];
    const rate = 0.189;
    const v = launch(from, [0, 0, 8], 6, 9.81, rate)!;
    expect(v[2]).toBeGreaterThan(12);
    const position = [...from] as [number, number, number];
    const velocity = [...v] as [number, number, number];
    for (let i = 0; i < 1333; i++) flyThroughAir(position, velocity, [0, 0, 0], rate, 9.81, 1e-3);
    expect(position[2]).toBeCloseTo(8, 1);
    expect(position[1]).toBeCloseTo(0, 0);
  });

  it('gives no throw for a body drag keeps from getting there in time', () => {
    // A gram's cube of 10 cm: it falls at under a metre a second
    expect(launch([0, 1.5, 0], [6, 0, 0], 6, 9.81, 9.45)).toBeUndefined();
  });
});
