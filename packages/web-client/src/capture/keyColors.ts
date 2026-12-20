import type { CapturedFrame } from '@renderer/frame/capture';

export type KeyColorId = 'green' | 'blue' | 'magenta';

export interface KeyColor {
  id: KeyColorId;
  hex: string;
  /** Encoded sRGB, 0..1 */
  color: readonly [number, number, number];
  /** Hue in degrees */
  hue: number;
}

function keyColor(id: KeyColorId, hex: string): KeyColor {
  const value = parseInt(hex.slice(1), 16);
  const color = [(value >> 16) / 255, ((value >> 8) & 0xff) / 255, (value & 0xff) / 255] as const;
  return { id, hex, color, hue: hueOf(color[0], color[1], color[2]) };
}

// The broadcast chroma green and blue, and magenta for a subject that wears both
export const KEY_COLORS: readonly KeyColor[] = [
  keyColor('green', '#00B140'),
  keyColor('blue', '#0047BB'),
  keyColor('magenta', '#FF00FF'),
];

export function keyColorOf(id: KeyColorId): KeyColor {
  return KEY_COLORS.find((key) => key.id === id)!;
}

// Hues closer than this to a key are keyed out with it
const KEY_REACH = 40;
// Colours less saturated than this a keyer leaves alone
const MIN_SATURATION = 0.2;
// Every this many pixels: the decision needs a distribution, not every pixel
const SAMPLE_STRIDE = 7;

/**
 * The key colour a keyer would take least of the subject with: of a transparent capture's
 * covered pixels, the share of saturated colour near each key's hue, the key with the least.
 */
export function recommendKeyColor(frame: CapturedFrame): {
  id: KeyColorId;
  shares: Record<KeyColorId, number>;
} {
  const weight: Record<KeyColorId, number> = { green: 0, blue: 0, magenta: 0 };
  let total = 0;
  const { data } = frame;
  for (let i = 0; i < data.length; i += 4 * SAMPLE_STRIDE) {
    const a = data[i + 3] / 255;
    if (a < 0.5) continue;
    const r = data[i] / 255;
    const g = data[i + 1] / 255;
    const b = data[i + 2] / 255;
    total += 1;
    const max = Math.max(r, g, b);
    const saturation = max > 0 ? (max - Math.min(r, g, b)) / max : 0;
    if (saturation < MIN_SATURATION) continue;
    const hue = hueOf(r, g, b);
    for (const key of KEY_COLORS) {
      const distance = Math.abs(((hue - key.hue + 540) % 360) - 180);
      if (distance < KEY_REACH) weight[key.id] += saturation;
    }
  }
  const shares = {
    green: total > 0 ? weight.green / total : 0,
    blue: total > 0 ? weight.blue / total : 0,
    magenta: total > 0 ? weight.magenta / total : 0,
  };
  const id = KEY_COLORS.reduce((best, key) => (shares[key.id] < shares[best.id] ? key : best)).id;
  return { id, shares };
}

function hueOf(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  if (delta === 0) return 0;
  let hue: number;
  if (max === r) hue = ((g - b) / delta) % 6;
  else if (max === g) hue = (b - r) / delta + 2;
  else hue = (r - g) / delta + 4;
  return (hue * 60 + 360) % 360;
}
