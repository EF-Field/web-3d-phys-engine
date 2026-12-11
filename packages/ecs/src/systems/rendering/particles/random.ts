import { uniformFloat64 } from 'pure-rand/distribution/uniformFloat64';
import { mersenne } from 'pure-rand/generator/mersenne';
import type { RandomGenerator } from 'pure-rand/types/RandomGenerator';

/**
 * Deterministic randomness of the particle simulation. Unity's Shuriken RNG is not public, so
 * the goal is "same distributions, reproducible here", not per-particle parity with Unity.
 *
 * A system draws from one sequential stream: its start delay, its emission decisions and, at
 * each birth, the particle's whole set of random values (one per purpose, in Salt order).
 * A particle's values are therefore fixed at birth and never depend on which modules read
 * them later.
 */
export class ParticleRandom {
  private generator: RandomGenerator;

  constructor(seed = 0) {
    this.generator = mersenne(seed);
  }

  reset(seed: number): void {
    // Mersenne Twister's seeding spreads neighbouring seeds over unrelated streams
    this.generator = mersenne(seed);
  }

  /** Uniform in [0, 1). */
  next(): number {
    return uniformFloat64(this.generator);
  }
}

/** The seed of system `index` of an effect: the cooked seed offset by the index. */
export function systemSeed(seed: number, index: number): number {
  return (seed + Math.imul(index + 1, 0x9e3779b9)) | 0;
}

// Slots of a particle's random values, drawn at birth in this order
export const Salt = {
  Random: 0,
  Lifetime: 1,
  Speed: 2,
  Size: 3,
  Rotation: 4,
  RotationFlip: 5,
  Color: 6,
  Gravity: 7,
  ShapeA: 8,
  ShapeB: 9,
  ShapeC: 10,
  ShapeD: 11,
  ShapeDirA: 12,
  ShapeDirB: 13,
  ShapePosA: 14,
  ShapePosB: 15,
  ShapePosC: 16,
  ColorOverLifetime: 17,
  SizeOverLifetime: 18,
  RotationOverLifetime: 19,
  RotationBySpeed: 20,
  VelocityOverLifetime: 21,
  Orbital: 22,
  Radial: 23,
  SpeedModifier: 24,
  Force: 25,
  LimitVelocity: 26,
  Drag: 27,
  InheritVelocity: 28,
  NoiseStrength: 29,
  SheetFrame: 30,
  SheetStartFrame: 31,
  SheetRow: 32,
  Custom1: 33,
  Custom2: 34,
  Trail: 35,
  // Per-axis independent random salts so 3D/4D curves and vector modules don't correlate axes
  SizeY: 36,
  SizeZ: 37,
  RotationY: 38,
  RotationZ: 39,
  SizeOverLifetimeY: 40,
  SizeOverLifetimeZ: 41,
  RotationOverLifetimeY: 42,
  RotationOverLifetimeZ: 43,
  RotationBySpeedY: 44,
  RotationBySpeedZ: 45,
  VolLinearY: 46,
  VolLinearZ: 47,
  VolOrbitalY: 48,
  VolOrbitalZ: 49,
  VolOffsetX: 50,
  VolOffsetY: 51,
  VolOffsetZ: 52,
  ForceY: 53,
  ForceZ: 54,
  LimitVelocityY: 55,
  LimitVelocityZ: 56,
  NoiseStrengthY: 57,
  NoiseStrengthZ: 58,
  NoiseRemapX: 59,
  NoiseRemapY: 60,
  NoiseRemapZ: 61,
  Custom1Y: 62,
  Custom1Z: 63,
  Custom1W: 64,
  Custom2Y: 65,
  Custom2Z: 66,
  Custom2W: 67,
  LifetimeByEmitterSpeed: 68,
  ColorBySpeed: 69,
  SizeBySpeed: 70,
  SizeBySpeedY: 71,
  SizeBySpeedZ: 72,
} as const;

/** Random values per particle. */
export const PARTICLE_RANDOMS = Object.keys(Salt).length;
