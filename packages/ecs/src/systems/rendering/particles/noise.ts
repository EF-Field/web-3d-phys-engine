import { createNoise2D, createNoise3D, createNoise4D } from 'simplex-noise';
import { ParticleRandom } from './random';

/**
 * The noise field of the Noise module: 2D (1D spatial + scroll), 3D (2D spatial + scroll),
 * and 4D (3D spatial + scroll) simplex noise matching `NoiseModule.quality` (`0 | 1 | 2`).
 * The permutation tables are built from a fixed seed, so the field is identical on every run.
 */
const fieldRandom = new ParticleRandom(0x5eed);
const noise4 = createNoise4D(() => fieldRandom.next());
const noise3 = createNoise3D(() => fieldRandom.next());
const noise2 = createNoise2D(() => fieldRandom.next());

/**
 * Fractal sum of `octaves` layers: each layer's amplitude is multiplied by `octaveMultiplier`
 * and its frequency by `octaveScale`, normalized by the total amplitude.
 * `quality`: `0` = 1D, `1` = 2D, `2` = 3D (default).
 */
export function fractalNoise(
  x: number,
  y: number,
  z: number,
  scroll: number,
  octaves: number,
  octaveMultiplier: number,
  octaveScale: number,
  quality: 0 | 1 | 2 = 2,
): number {
  let sum = 0;
  let amplitude = 1;
  let total = 0;
  let frequency = 1;
  const n = Math.max(1, Math.min(8, Math.floor(octaves)));
  for (let i = 0; i < n; i++) {
    const sample =
      quality === 0
        ? noise2(x * frequency, scroll * frequency)
        : quality === 1
          ? noise3(x * frequency, y * frequency, scroll * frequency)
          : noise4(x * frequency, y * frequency, z * frequency, scroll * frequency);
    sum += sample * amplitude;
    total += amplitude;
    amplitude *= octaveMultiplier;
    frequency *= octaveScale;
  }
  return total > 0 ? sum / total : 0;
}
