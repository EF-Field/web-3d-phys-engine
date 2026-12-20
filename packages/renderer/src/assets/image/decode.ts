// An image file decoded to its texels exactly as authored: RGBA8, straight alpha, no color
// conversion. A data texture (a ramp, a mask, a surface map) is read by a shader as numbers, so
// its RGB must survive its alpha bit for bit. The browser does not guarantee that: a 2D canvas
// premultiplies, and so does WebKit's ImageBitmap whatever `premultiplyAlpha` asks for, so an RGB
// under a low alpha comes back quantized (133,51,50 at alpha 1 reads 255,0,0). The formats that
// carry alpha are therefore decoded here: PNG, and the lossless WebP a deployed asset set
// publishes its PNGs as.

import { convertIndexedToRgb, decode, hasPngSignature } from 'fast-png';
import { decodeWebP, isWebP } from './webp';

/** Texels of an image: rows top to bottom, RGBA8, straight alpha. */
export interface DecodedImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

/**
 * The texels of a PNG, a WebP or a format without alpha, which alone is left to the browser.
 * Runs where `OffscreenCanvas` does: a window or a worker.
 */
export async function decodeImage(bytes: Uint8Array): Promise<DecodedImage> {
  if (hasPngSignature(bytes)) return decodePNG(bytes);
  if (isWebP(bytes)) return decodeWebP(bytes);
  if (!isOpaqueFormat(bytes)) {
    throw new Error('[decodeImage] neither PNG, WebP, JPEG nor BMP');
  }
  const bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]), {
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none',
  });
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('[decodeImage] no 2d context');
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  return { width: canvas.width, height: canvas.height, data: new Uint8Array(data.buffer) };
}

// JPEG (FF D8 FF) or BMP ("BM")
function isOpaqueFormat(bytes: Uint8Array): boolean {
  return (
    (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) ||
    (bytes[0] === 0x42 && bytes[1] === 0x4d)
  );
}

export function decodePNG(bytes: Uint8Array): DecodedImage {
  const png = decode(bytes);
  const { width, height } = png;
  const count = width * height;
  const out = new Uint8Array(count * 4);

  if (png.palette) {
    const rgb = convertIndexedToRgb(png);
    const channels = rgb.length / count;
    for (let i = 0; i < count; i++) {
      out[i * 4] = rgb[i * channels];
      out[i * 4 + 1] = rgb[i * channels + 1];
      out[i * 4 + 2] = rgb[i * channels + 2];
      out[i * 4 + 3] = channels === 4 ? rgb[i * channels + 3] : 255;
    }
    return { width, height, data: out };
  }

  const { channels, data, depth } = png;
  // A 16-bit sample to 8 bits, rounded: v * 255 / 65535 = v / 257
  const to8 = depth === 16 ? (v: number) => Math.round(v / 257) : (v: number) => v;
  // tRNS of a gray or RGB image: the one color that is fully transparent, in sample units
  const key = png.transparency;
  for (let i = 0; i < count; i++) {
    const s = i * channels;
    const o = i * 4;
    if (channels <= 2) {
      const gray = data[s];
      out[o] = out[o + 1] = out[o + 2] = to8(gray);
      out[o + 3] = channels === 2 ? to8(data[s + 1]) : key && gray === key[0] ? 0 : 255;
    } else {
      out[o] = to8(data[s]);
      out[o + 1] = to8(data[s + 1]);
      out[o + 2] = to8(data[s + 2]);
      out[o + 3] =
        channels === 4
          ? to8(data[s + 3])
          : key && data[s] === key[0] && data[s + 1] === key[1] && data[s + 2] === key[2]
            ? 0
            : 255;
    }
  }
  return { width, height, data: out };
}

/** The texels as an `ImageData`, which every WebGPU upload copies as they are. */
export function imageDataOf(image: DecodedImage): ImageData {
  const { data } = image;
  return new ImageData(
    new Uint8ClampedArray(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength),
    image.width,
    image.height,
  );
}
