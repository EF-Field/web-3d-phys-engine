// basis_universal's transcoder (basis/, the official Emscripten build) driven for one job:
// a KTX2 file of UASTC blocks in, BC7 or ASTC blocks out, level by level.

import type { DecodedImage } from '../image/decode';
import type { CompressedTexture, CompressedTextureTarget } from './types';

interface BasisKTX2File {
  isValid(): boolean;
  isUASTC(): boolean;
  getWidth(): number;
  getHeight(): number;
  getLevels(): number;
  getLayers(): number;
  getFaces(): number;
  startTranscoding(): number;
  getImageTranscodedSizeInBytes(level: number, layer: number, face: number, format: number): number;
  transcodeImage(
    dst: Uint8Array,
    level: number,
    layer: number,
    face: number,
    format: number,
    alphaForOpaque: number,
    channel0: number,
    channel1: number,
  ): number;
  close(): void;
  delete(): void;
}

export interface BasisModule {
  initializeBasis(): void;
  KTX2File: new (bytes: Uint8Array) => BasisKTX2File;
  transcoder_texture_format: Record<string, { value: number }>;
}

/** The transcoder from its script text (a classic script defining `BASIS`) and wasm. */
export async function instantiateBasis(script: string, wasm: ArrayBuffer): Promise<BasisModule> {
  // The Emscripten build is a classic script defining `BASIS`, its module factory
  const factory = new Function(`${script}\nreturn BASIS;`)() as (options: {
    wasmBinary: ArrayBuffer;
  }) => Promise<BasisModule>;
  const module = await factory({ wasmBinary: wasm });
  module.initializeBasis();
  return module;
}

export function transcodeKTX2File(
  module: BasisModule,
  bytes: ArrayBuffer,
  target: CompressedTextureTarget,
): CompressedTexture {
  return readKTX2File(module, bytes, (file) => {
    const formats = module.transcoder_texture_format;
    const format = (target === 'bc7' ? formats.cTFBC7_RGBA : formats.cTFASTC_4x4_RGBA).value;
    const levels: Uint8Array[] = [];
    for (let level = 0; level < file.getLevels(); level++) {
      levels.push(transcodeLevel(file, level, format));
    }
    return { kind: 'compressed', target, width: file.getWidth(), height: file.getHeight(), levels };
  });
}

/** The texels (RGBA8) of a KTX2 file's largest level no more than `side` across. */
export function decodeKTX2File(
  module: BasisModule,
  bytes: ArrayBuffer,
  side: number,
): DecodedImage {
  return readKTX2File(module, bytes, (file) => {
    const size = (level: number) => ({
      width: Math.max(1, file.getWidth() >> level),
      height: Math.max(1, file.getHeight() >> level),
    });
    let level = 0;
    while (level < file.getLevels() - 1 && Math.max(size(level).width, size(level).height) > side) {
      level++;
    }
    const format = module.transcoder_texture_format.cTFRGBA32.value;
    return { ...size(level), data: transcodeLevel(file, level, format) };
  });
}

function transcodeLevel(file: BasisKTX2File, level: number, format: number): Uint8Array {
  const data = new Uint8Array(file.getImageTranscodedSizeInBytes(level, 0, 0, format));
  if (!file.transcodeImage(data, level, 0, 0, format, 0, -1, -1)) {
    throw new Error(`transcoding level ${level} failed`);
  }
  return data;
}

function readKTX2File<T>(
  module: BasisModule,
  bytes: ArrayBuffer,
  read: (file: BasisKTX2File) => T,
): T {
  const file = new module.KTX2File(new Uint8Array(bytes));
  try {
    if (!file.isValid()) throw new Error('not a valid KTX2 file');
    if (!file.isUASTC()) throw new Error('not UASTC LDR 4x4');
    if (file.getLayers() > 1 || file.getFaces() > 1) throw new Error('not a plain 2D texture');
    if (!file.startTranscoding()) throw new Error('startTranscoding failed');
    return read(file);
  } finally {
    file.close();
    file.delete();
  }
}
