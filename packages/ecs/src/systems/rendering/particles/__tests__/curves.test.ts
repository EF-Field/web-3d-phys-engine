import type { VfxShape } from '@renderer/assets/vfx/types';
import { describe, expect, it } from 'vitest';
import { evalCurve, evalCurve3, evalGradient, evalKeyedCurve } from '../curves';
import { fractalNoise } from '../noise';
import { PARTICLE_RANDOMS, ParticleRandom, systemSeed } from '../random';
import { resolveShape, sampleShape } from '../shape';

const ramp = (from: number, to: number, n = 64) =>
  Array.from({ length: n }, (_, i) => from + ((to - from) * i) / (n - 1));

describe('curve evaluation', () => {
  it('replaces a keyed scalar and minScalar, and keeps the authored value where NaN', () => {
    const N = Number.NaN;
    expect(evalKeyedCurve({ kind: 'const', value: 3 }, 0, 0, 7, N)).toBe(7);
    expect(evalKeyedCurve({ kind: 'const', value: 3 }, 0, 0, N, N)).toBe(3);
    const range = { kind: 'randomConst' as const, min: 1, max: 2 };
    expect(evalKeyedCurve(range, 0, 0.5, 6, 4)).toBe(5);
    expect(evalKeyedCurve(range, 0, 0.5, 3, N)).toBe(2);
    const curve = { kind: 'curve' as const, samples: ramp(0, 1), scale: 2 };
    expect(evalKeyedCurve(curve, 0.5, 0, 10, N)).toBeCloseTo(5, 5);
    expect(evalKeyedCurve(curve, 0.5, 0, N, N)).toBeCloseTo(1, 5);
  });

  it('reads constants and random constants', () => {
    expect(evalCurve({ kind: 'const', value: 3 }, 0.7, 0.2)).toBe(3);
    expect(evalCurve({ kind: 'randomConst', min: 2, max: 4 }, 0.7, 0.25)).toBe(2.5);
  });

  it('interpolates samples linearly and applies the multiplier', () => {
    const curve = { kind: 'curve' as const, samples: ramp(0, 1), scale: 2 };
    expect(evalCurve(curve, 0, 0)).toBe(0);
    expect(evalCurve(curve, 1, 0)).toBe(2);
    expect(evalCurve(curve, 0.5, 0)).toBeCloseTo(1, 6);
    // between two samples
    const step = { kind: 'curve' as const, samples: [0, 10], scale: 1 };
    expect(evalCurve(step, 0.25, 0)).toBeCloseTo(2.5, 6);
    // clamped outside [0, 1]
    expect(evalCurve(curve, -1, 0)).toBe(0);
    expect(evalCurve(curve, 2, 0)).toBe(2);
  });

  it('lerps a random curve pair by the particle factor', () => {
    const curve = { kind: 'randomCurve' as const, min: ramp(0, 0), max: ramp(4, 4), scale: 0.5 };
    expect(evalCurve(curve, 0.3, 0.5)).toBeCloseTo(1, 6);
  });

  it('reads a non-separate 3D curve uniformly', () => {
    const c = { separate: false as const, x: { kind: 'const' as const, value: 5 } };
    expect(evalCurve3(c, 2, 0, 0)).toBe(5);
    const s = {
      separate: true as const,
      x: { kind: 'const' as const, value: 1 },
      y: { kind: 'const' as const, value: 2 },
      z: { kind: 'const' as const, value: 3 },
    };
    expect([0, 1, 2].map((a) => evalCurve3(s, a, 0, 0))).toEqual([1, 2, 3]);
  });
});

describe('gradient evaluation', () => {
  const out = new Float32Array(4);
  it('samples RGBA and lerps random gradients', () => {
    const black = Array.from({ length: 64 * 4 }, (_, i) => (i % 4 === 3 ? 1 : 0));
    const fade = Array.from({ length: 64 * 4 }, (_, i) =>
      i % 4 === 3 ? 1 - Math.floor(i / 4) / 63 : 1,
    );
    evalGradient({ kind: 'gradient', samples: fade }, 1, 0, out, 0);
    expect(Array.from(out)).toEqual([1, 1, 1, 0]);
    evalGradient({ kind: 'gradient', samples: fade }, 0.5, 0, out, 0);
    expect(out[3]).toBeCloseTo(0.5, 5);
    evalGradient({ kind: 'randomGradient', min: black, max: fade }, 0, 0.5, out, 0);
    // Midpoint interpolated in sRGB between linear 0 and 1 -> unityGammaToLinear(0.5)
    expect(out[0]).toBeCloseTo(0.214041, 4);
    expect(out[3]).toBeCloseTo(1, 5);
    evalGradient({ kind: 'randomFromGradient', samples: fade }, 0, 1, out, 0);
    expect(out[3]).toBeCloseTo(0, 5);
    evalGradient(
      { kind: 'randomColor', min: [0, 0, 0, 0], max: [1, 2, 3, 4], applyActiveColorSpace: false },
      0,
      0.5,
      out,
      0,
    );
    expect(Array.from(out)).toEqual([0.5, 1, 1.5, 2]);
  });
});

describe('randomness and noise', () => {
  it('replays a seeded stream', () => {
    const a = new ParticleRandom(42);
    const b = new ParticleRandom(42);
    for (let i = 0; i < 10; i++) expect(a.next()).toBe(b.next());
    // Neighbouring system seeds give unrelated streams
    expect(new ParticleRandom(systemSeed(7, 0)).next()).not.toBe(
      new ParticleRandom(systemSeed(7, 1)).next(),
    );
  });

  it('is smooth, bounded and deterministic', () => {
    for (let i = 0; i < 100; i++) {
      const v = fractalNoise(i * 0.37, i * 0.11, i * 0.73, i * 0.05, 3, 0.5, 2);
      expect(Math.abs(v)).toBeLessThanOrEqual(1.1);
    }
    const at = (x: number) => fractalNoise(x, 0.5, 0.5, 0, 1, 0.5, 2);
    expect(Math.abs(at(0.5) - at(0.501))).toBeLessThan(0.01);
    expect(fractalNoise(0.3, 0.7, 0.1, 0.2, 2, 0.5, 2)).toBe(
      fractalNoise(0.3, 0.7, 0.1, 0.2, 2, 0.5, 2),
    );
  });
});

describe('shape sampling', () => {
  const base: VfxShape = {
    type: 'sphere',
    radius: 2,
    radiusThickness: 0,
    angle: 0,
    arc: Math.PI * 2,
    arcMode: 'random',
    length: 1,
    donutRadius: 0.2,
    boxThickness: [0, 0, 0],
    position: [0, 0, 0],
    rotation: [0, 0, 0, 1],
    scale: [1, 1, 1],
    alignToDirection: false,
    randomDirection: 0,
    sphericalDirection: 0,
    randomPosition: 0,
    meshEmitFrom: 'vertex',
  };
  const out = new Float32Array(6);
  const random = new ParticleRandom(3);
  // One particle's random values
  const draw = () => Float32Array.from({ length: PARTICLE_RANDOMS }, () => random.next());

  it('emits on a sphere surface, outward', () => {
    const shape = resolveShape(base, undefined);
    for (let s = 1; s < 50; s++) {
      sampleShape(shape, draw(), 0, 0, 1, 0, 0, out);
      expect(Math.hypot(out[0], out[1], out[2])).toBeCloseTo(2, 4);
      expect(out[0] * out[3] + out[1] * out[4] + out[2] * out[5]).toBeCloseTo(2, 4);
    }
  });

  it('emits a zero-angle cone along +Z from the base disc, offset by the shape position', () => {
    const shape = resolveShape(
      { ...base, type: 'cone', radius: 1, radiusThickness: 1, position: [0, 1, 0] },
      undefined,
    );
    for (let s = 1; s < 50; s++) {
      sampleShape(shape, draw(), 0, 0, 1, 0, 0, out);
      expect(out[2]).toBeCloseTo(0, 5);
      expect(Math.hypot(out[0], out[1] - 1)).toBeLessThanOrEqual(1 + 1e-5);
      expect(out[5]).toBeCloseTo(1, 5);
    }
  });

  it('spreads a burst evenly around a circle', () => {
    const shape = resolveShape(
      { ...base, type: 'circle', radius: 1, arcMode: 'burstSpread' },
      undefined,
    );
    sampleShape(shape, draw(), 0, 1, 4, 0, 0, out);
    // a quarter turn, mirrored into the engine frame (x negated)
    expect(out[0]).toBeCloseTo(0, 5);
    expect(out[1]).toBeCloseTo(1, 5);
    sampleShape(shape, draw(), 0, 0, 4, 0, 0, out);
    expect(out[0]).toBeCloseTo(-1, 5);
  });

  it('walks a looping arc by its phase, snapped to the spread', () => {
    const shape = resolveShape(
      { ...base, type: 'circle', radius: 1, arcMode: 'loop', arcSpread: 0.25 },
      undefined,
    );
    // 1.3 passes: three tenths of the way round, snapped down to the quarter turn
    sampleShape(shape, draw(), 0, 0, 1, 1.3, 0, out);
    expect(out[0]).toBeCloseTo(0, 5);
    expect(out[1]).toBeCloseTo(1, 5);
  });

  it('places an edge point by the radius mode, not the arc mode', () => {
    const shape = resolveShape(
      { ...base, type: 'edge', radius: 2, arcMode: 'loop', radiusMode: 'pingPong' },
      undefined,
    );
    // 1.25 passes ping-ponged: on the way back, three quarters along the edge (x mirrored)
    sampleShape(shape, draw(), 0, 0, 1, 0, 1.25, out);
    expect(out[0]).toBeCloseTo(-1, 5);
  });
});
