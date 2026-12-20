import { describe, expect, it } from 'vitest';
import { equirectOf } from '../prefabs/skyImage';

const HALF_ONE = 0x3c00;

// A cubemap whose face k alone is lit
function litFace(size: number, lit: number): Uint8Array {
  const halves = new Uint16Array(6 * size * size * 4);
  for (let i = 0; i < size * size; i++) halves[(lit * size * size + i) * 4] = HALF_ONE;
  return new Uint8Array(halves.buffer);
}

describe('equirectOf', () => {
  // The middle of the direction's texels in the panorama an environment is read from: u = 0.5 looks
  // along +x, a quarter turn on along +z, rows from the zenith down
  it.each([
    ['+x', 0, 0.5, 0.5],
    ['-x', 1, 0, 0.5],
    ['+y', 2, 0.3, 0],
    ['-y', 3, 0.3, 1],
    ['+z', 4, 0.75, 0.5],
    ['-z', 5, 0.25, 0.5],
  ])('shows the %s face where it is', (_, face, u, v) => {
    const { width, height, data } = equirectOf(litFace(8, face), 8);
    expect([width, height]).toEqual([32, 16]);
    const x = Math.min(Math.floor(u * width), width - 1);
    const y = Math.min(Math.floor(v * height), height - 1);
    expect(data[(y * width + x) * 4]).toBeCloseTo(1);
    const opposite = ((y === 0 || y === 15 ? 15 - y : y) * width + ((x + 16) % width)) * 4;
    expect(data[opposite]).toBe(0);
  });
});
