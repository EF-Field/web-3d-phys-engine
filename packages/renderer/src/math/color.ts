/**
 * Canonical sRGB / Unity gamma-to-linear color-space conversions.
 *
 * Single source of truth shared across renderer passes and material families.
 */

/** Convert an IEC 61966-2-1 sRGB channel in [0, 1] to linear light. */
export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/**
 * Unity's Mathf.GammaToLinearSpace: IEC sRGB curve below 1 and pow 2.2 above 1,
 * matching how HDR `[Gamma]` colors (values > 1) are decoded.
 */
export function unityGammaToLinear(value: number): number {
  if (value <= 0.04045) {
    return value / 12.92;
  }
  if (value < 1) {
    return Math.pow((value + 0.055) / 1.055, 2.4);
  }
  return Math.pow(value, 2.2);
}

/** Inverse of unityGammaToLinear: gamma value Unity serializes for linear `value`. */
export function unityLinearToGamma(value: number): number {
  if (value <= 0.0031308) {
    return value * 12.92;
  }
  if (value < 1) {
    return 1.055 * Math.pow(value, 1 / 2.4) - 0.055;
  }
  return Math.pow(value, 1 / 2.2);
}
