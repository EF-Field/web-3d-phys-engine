import chroma from 'chroma-js';

/**
 * Convert HSL color to RGB
 * @param h Hue (0-360)
 * @param s Saturation (0-100)
 * @param l Lightness (0-100)
 * @returns RGB color object
 */
export function hslToRgb(h: number, s: number, l: number): RgbColor {
  const [r, g, b] = chroma.hsl(h, s / 100, l / 100).rgb();
  return { r, g, b };
}

export function randomRgb(alpha?: number): RgbaColor {
  const [r, g, b] = chroma.random().rgb();
  return { r, g, b, a: alpha ?? 1 };
}

/**
 * Parse a CSS color string (hex, rgb, named) into an RgbaColor.
 * Use this instead of `chroma(...)` directly when the target field expects RgbaColor.
 */
export function rgba(input: string, alpha = 1): RgbaColor {
  const [r, g, b] = chroma(input).rgb();
  return { r, g, b, a: alpha };
}

export type RgbColor = {
  r: number;
  g: number;
  b: number;
};

export type RgbaColor = RgbColor & {
  a: number;
};
