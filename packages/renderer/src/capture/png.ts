import encode, { init } from '@jsquash/png/encode.js';
import wasmUrl from '@jsquash/png/codec/pkg/squoosh_png_bg.wasm?url';
import type { CapturedFrame } from '../frame/capture';

let ready: Promise<unknown> | undefined;

/**
 * A captured frame as a PNG file, losslessly (Rust's png crate in wasm): with its alpha when it
 * has one, opaque otherwise. Not through a 2D canvas, which stores premultiplied colour and
 * would lose the colour of the faint glow a transparent picture is made of.
 */
export async function encodePNG(frame: CapturedFrame, alpha: boolean): Promise<Uint8Array> {
  ready ??= init(new URL(wasmUrl, self.location.href));
  await ready;
  const { width, height } = frame;
  const data = new Uint8ClampedArray(alpha ? frame.data : opaque(frame.data));
  return new Uint8Array(await encode({ data, width, height, colorSpace: 'srgb' }));
}

// The encoder writes RGBA: a picture without alpha is written fully opaque
function opaque(rgba: Uint8Array): Uint8Array {
  const out = rgba.slice();
  for (let i = 3; i < out.length; i += 4) out[i] = 255;
  return out;
}
