const LINEAR = Float32Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

/** An 8 bit sRGB channel, linear. */
export const srgbToLinear = (channel: number): number => LINEAR[channel];

/** Linear rgb as sRGB 0xRRGGBB. */
export function packSrgb(r: number, g: number, b: number): number {
  return (channel(r) << 16) | (channel(g) << 8) | channel(b);
}

function channel(value: number): number {
  const c = Math.min(Math.max(value, 0), 1);
  return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
}
