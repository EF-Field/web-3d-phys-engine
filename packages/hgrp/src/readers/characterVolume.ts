import type { AutoExposure } from '@renderer/webGPU/renderer/autoExposure';
import type { GradingSettings } from '@renderer/webGPU/renderer/passes/grading';

import type { HGRPCharacterVolume } from '../formats/characterVolume';
import { srgbToLinear } from '../frames';

type Vec3 = [number, number, number];
type Vec4 = [number, number, number, number];

/** The character screen's picture in the engine's settings: what its volume sets, nothing else. */
export interface HGRPCharacterPicture {
  grading: Partial<GradingSettings>;
  /** Stops added to the exposure */
  exposureStops: number;
  /** Undefined: the exposure stays fixed */
  autoExposure?: AutoExposure;
  bloom?: { threshold: number; intensity: number; scatter: number; tint: Vec3 };
  /** Present when the volume tints the environment term itself: skin apart from the rest */
  ambientTint?: { base: Vec3; skin: Vec3 };
}

const linear = (c: readonly number[]): Vec3 => [
  srgbToLinear(c[0]),
  srgbToLinear(c[1]),
  srgbToLinear(c[2]),
];

// An ambient tint as the shading multiplies by it: the colour's hue and saturation at the value
// 2 / (2 - saturation), which keeps a saturated tint from darkening
function ambientTint([r, g, b]: readonly number[]): Vec3 {
  const max = Math.max(r, g, b);
  if (max <= 0) return [1, 1, 1];
  const saturation = (max - Math.min(r, g, b)) / max;
  const value = 2 / (2 - saturation);
  return [(r / max) * value, (g / max) * value, (b / max) * value];
}

// A shadows / midtones / highlights control as the shader multiplies by it: the colour made
// linear, then the weight added, four times stronger when it brightens
function toneMultiplier([r, g, b, w]: Vec4): Vec3 {
  const weight = w * (w < 0 ? 1 : 4);
  return linear([r, g, b]).map((c) => Math.max(c + weight, 0)) as Vec3;
}

export function readCharacterPicture(volume: HGRPCharacterVolume): HGRPCharacterPicture {
  const picture: HGRPCharacterPicture = { grading: {}, exposureStops: 0 };
  const { grading, tones, bloom, exposure, character } = volume;
  const { shadowTintControl, shadowTintColor, skinShadowTintColor } = character ?? {};
  if (shadowTintControl === 1 && Array.isArray(shadowTintColor)) {
    picture.ambientTint = {
      base: ambientTint(shadowTintColor),
      skin: Array.isArray(skinShadowTintColor) ? ambientTint(skinShadowTintColor) : [1, 1, 1],
    };
  }
  if (grading) {
    Object.assign(picture.grading, {
      contrast: 1 + grading.contrast / 100,
      colorFilter: linear(grading.colorFilter),
      hueShift: grading.hueShift / 360,
      saturation: 1 + grading.saturation / 100,
    });
    picture.exposureStops += grading.postExposure;
  }
  if (tones) {
    Object.assign(picture.grading, {
      shadows: toneMultiplier(tones.shadows),
      midtones: toneMultiplier(tones.midtones),
      highlights: toneMultiplier(tones.highlights),
      toneLimits: tones.limits,
    });
  }
  if (exposure) {
    if ('metered' in exposure) picture.autoExposure = { ...exposure.metered };
    else picture.exposureStops += exposure.compensation;
  }
  if (bloom) {
    picture.bloom = {
      threshold: srgbToLinear(bloom.threshold),
      intensity: bloom.intensity,
      // The volume's 0..1 slider over the upsample blend's 0.05..0.95
      scatter: 0.05 + 0.9 * bloom.scatter,
      tint: linear(bloom.tint),
    };
  }
  return picture;
}
