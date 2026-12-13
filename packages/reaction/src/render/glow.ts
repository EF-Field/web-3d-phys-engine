import { blackbodyRadiance } from '../core/radiance';

export type Rgb = [number, number, number];

// What the eye makes of thermal light spans many orders of magnitude between a dull red heat
// and white heat; the glow keeps the black body's hue and puts its brightness on a log scale
// between these two temperatures (K)
const GLOW_FROM = 700;
const GLOW_FULL = 2000;
const GLOW_PEAK = 1.8;
const luminance = (rgb: Rgb): number => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
const GLOW_FLOOR = Math.log(luminance(blackbodyRadiance(GLOW_FROM)));
const GLOW_SPAN = Math.log(luminance(blackbodyRadiance(GLOW_FULL))) - GLOW_FLOOR;

/** A hot body's own light: black body radiation at its temperature. */
export function incandescence(temperature: number): Rgb {
  if (!(temperature > GLOW_FROM)) return [0, 0, 0];
  const light = blackbodyRadiance(temperature);
  const level = Math.min(1, (Math.log(luminance(light)) - GLOW_FLOOR) / GLOW_SPAN);
  const peak = Math.max(light[0], light[1], light[2]);
  const gain = (GLOW_PEAK * level) / peak;
  return [light[0] * gain, light[1] * gain, light[2] * gain];
}
