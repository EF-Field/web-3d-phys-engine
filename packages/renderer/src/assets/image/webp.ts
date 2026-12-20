// WebP decoded by libwebp (@jsquash/webp), whose RGBA output is the file's own straight-alpha
// texels.

import decode, { init } from '@jsquash/webp/decode';
import instantiate from '@jsquash/webp/codec/dec/webp_dec.wasm?init';
import type { DecodedImage } from './decode';

let ready: Promise<void> | undefined;

// The wasm goes through Vite's import: the package's own lookup beside its script breaks once the
// script is bundled.
function initDecoder(): Promise<void> {
  return new Promise((resolve, reject) => {
    init({
      instantiateWasm: (imports, done: (instance: WebAssembly.Instance) => void) => {
        instantiate(imports).then(done, reject);
        return {};
      },
    }).then(resolve, reject);
  });
}

export async function decodeWebP(bytes: Uint8Array): Promise<DecodedImage> {
  await (ready ??= initDecoder());
  const { width, height, data } = await decode(bytes.slice().buffer);
  return { width, height, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
}

// RFC 9649 section 2.4: "RIFF", the file size, "WEBP"
export function isWebP(bytes: Uint8Array): boolean {
  return ascii(bytes, 0) === 'RIFF' && ascii(bytes, 8) === 'WEBP';
}

function ascii(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + 4));
}
