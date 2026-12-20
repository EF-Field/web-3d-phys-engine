import { beforeAll, describe, expect, it, vi } from 'vitest';
import { decodeImage } from '../image/decode';

// 16x1 lossless WebP, texel i = (133, 51 + i, 50, i): what a 2D canvas would premultiply away
const LOW_ALPHA_WEBP =
  'UklGRjYAAABXRUJQVlA4TCkAAAAvDwAAEH8gkE12pvz5UpjCkZmAbHggCIBY0KJFixYtWrToiOh/gHK6AwA=';

describe('decodeImage', () => {
  beforeAll(() => {
    // The decoder hands its texels back as one, which Node has none of
    vi.stubGlobal(
      'ImageData',
      class {
        constructor(
          readonly data: Uint8ClampedArray,
          readonly width: number,
          readonly height: number,
        ) {}
      },
    );
    return () => vi.unstubAllGlobals();
  });

  it('keeps the rgb of a WebP under a low alpha', async () => {
    const image = await decodeImage(Uint8Array.from(Buffer.from(LOW_ALPHA_WEBP, 'base64')));
    expect([image.width, image.height]).toEqual([16, 1]);
    const texels = Array.from({ length: 16 }, (_, i) => [133, 51 + i, 50, i]).flat();
    expect([...image.data]).toEqual(texels);
  });

  it('refuses a format whose alpha the browser would premultiply', async () => {
    const gif = new TextEncoder().encode('GIF89a');
    await expect(decodeImage(gif)).rejects.toThrow('neither PNG');
  });
});
