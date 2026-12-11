import { quat, vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { hermiteCurve } from '../../curve';
import {
  type CameraImpulse,
  distanceDecay,
  envelopeAt,
  impulseLength,
  sampleImpulse,
} from '../impulse';

const envelope = { attack: 0, sustain: 0.2, decay: 0.1, holdForever: false };

const sine: CameraImpulse = {
  // One swing up and down over a second
  signal: {
    kind: 'fixed',
    duration: 1,
    y: hermiteCurve([
      { time: 0, value: 0, inSlope: 0, outSlope: 0 },
      { time: 0.25, value: 1, inSlope: 0, outSlope: 0 },
      { time: 0.5, value: 0, inSlope: 0, outSlope: 0 },
      { time: 0.75, value: -1, inSlope: 0, outSlope: 0 },
      { time: 1, value: 0, inSlope: 0, outSlope: 0 },
    ]),
  },
  amplitude: 0.5,
  frequency: 2,
  repeat: 'loop',
  randomize: false,
  envelope,
  radius: 10,
  dissipation: { mode: 'linear', distance: 20 },
};

describe('camera impulse', () => {
  it('holds full strength through the sustain and eases out over the decay', () => {
    expect(envelopeAt(envelope, 0.1)).toBe(1);
    expect(envelopeAt(envelope, 0.25)).toBeGreaterThan(0);
    expect(envelopeAt(envelope, 0.25)).toBeLessThan(1);
    expect(envelopeAt(envelope, 0.31)).toBe(0);
    expect(impulseLength(sine)).toBeCloseTo(0.3);
  });

  it('reaches in full within the radius and fades over the dissipation past it', () => {
    expect(distanceDecay(sine, 5)).toBe(1);
    expect(distanceDecay(sine, 20)).toBeCloseTo(0.5);
    expect(distanceDecay(sine, 30)).toBe(0);
  });

  it('plays the signal at its frequency, scaled by amplitude and strength', () => {
    const position = vec3.create();
    const rotation = quat.create();
    // 0.125 s at twice the rate is the signal's peak
    expect(sampleImpulse(sine, 0.125, 0, 1, position, rotation)).toBe(true);
    expect(position[1]).toBeCloseTo(0.5);
    sampleImpulse(sine, 0.125, 0, 0.5, position, rotation);
    expect(position[1]).toBeCloseTo(0.25);
    // Looped: a second and a quarter at twice the rate is the trough
    sampleImpulse(sine, 0.375 + 0.5, 0, 1, position, rotation);
    expect(position[1]).toBeCloseTo(-0.5);
    expect(sampleImpulse(sine, 0.125, 0, 0, position, rotation)).toBe(false);
  });

  it('turns by a noise’s orientation octaves, scaled down with the strength', () => {
    const noise: CameraImpulse = {
      ...sine,
      amplitude: 1,
      signal: {
        kind: 'noise',
        position: [],
        orientation: [
          {
            x: { frequency: 0, amplitude: 0, constant: true },
            y: { frequency: 0, amplitude: 0, constant: true },
            // A cosine at rest: half the amplitude, 10 degrees
            z: { frequency: 1, amplitude: 20, constant: true },
          },
        ],
      },
    };
    const position = vec3.create();
    const rotation = quat.create();
    sampleImpulse(noise, 0, 0, 0.5, position, rotation);
    const axis = vec3.create();
    const angle = quat.getAxisAngle(axis, rotation);
    expect((angle * 180) / Math.PI).toBeCloseTo(5);
    expect(Math.abs(axis[2])).toBeCloseTo(1);
  });
});
