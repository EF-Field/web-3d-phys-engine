import { createNoise4D } from 'simplex-noise';
import { ParticleRandom } from './random';

/**
 * The noise field of the Noise module: 4D simplex noise, the fourth dimension being the scroll
 * (Unity's "Scroll Speed" moves the field over time). The permutation table is built from a
 * fixed seed, so the field is identical on every run. Unity's own noise function is not
 * documented; this keeps its character (smooth, zero-mean, [-1, 1], frequency-scaled) without
 * claiming numeric parity.
 */
const fieldRandom = new ParticleRandom(0x5eed);
const noise4 = createNoise4D(() => fieldRandom.next());

/**
 * Fractal sum of `octaves` layers: each layer's amplitude is multiplied by `octaveMultiplier`
 * and its frequency by `octaveScale`, normalized by the total amplitude.
 */
export function fractalNoise(
  x: number,
  y: number,
  z: number,
  scroll: number,
  octaves: number,
  octaveMultiplier: number,
  octaveScale: number,
): number {
  let sum = 0;
  let amplitude = 1;
  let total = 0;
  let frequency = 1;
  const n = Math.max(1, Math.min(8, Math.floor(octaves)));
  for (let i = 0; i < n; i++) {
    sum += noise4(x * frequency, y * frequency, z * frequency, scroll * frequency) * amplitude;
    total += amplitude;
    amplitude *= octaveMultiplier;
    frequency *= octaveScale;
  }
  return total > 0 ? sum / total : 0;
}
