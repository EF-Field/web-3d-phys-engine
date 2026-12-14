// A texture whose GPU blocks were transcoded on the CPU side, ready to upload as is: the
// registry's texture entry for a KTX2 file, as an ImageData is for a PNG.

// The block formats a UASTC file transcodes to without loss of its own encoding (UASTC LDR 4x4
// is a subset of both): BC7 on desktop GPUs, ASTC 4x4 on Apple silicon and mobile.
export type CompressedTextureTarget = 'bc7' | 'astc';

export interface CompressedTexture {
  readonly kind: 'compressed';
  readonly target: CompressedTextureTarget;
  readonly width: number;
  readonly height: number;
  // Block data of each mip level, the largest first
  readonly levels: readonly Uint8Array[];
}

export const COMPRESSED_TEXTURE_FEATURES: readonly GPUFeatureName[] = [
  'texture-compression-bc',
  'texture-compression-astc',
];

// BC first: where both exist (Apple silicon), BC7 and ASTC 4x4 cost the same memory, and BC7
// is what every desktop GPU decodes natively.
export function compressedTextureTarget(
  features: GPUSupportedFeatures,
): CompressedTextureTarget | null {
  if (features.has('texture-compression-bc')) return 'bc7';
  if (features.has('texture-compression-astc')) return 'astc';
  return null;
}

export function compressedTextureFormat(
  target: CompressedTextureTarget,
  srgb: boolean,
): GPUTextureFormat {
  if (target === 'bc7') return srgb ? 'bc7-rgba-unorm-srgb' : 'bc7-rgba-unorm';
  return srgb ? 'astc-4x4-unorm-srgb' : 'astc-4x4-unorm';
}

export function isCompressedTexture(data: unknown): data is CompressedTexture {
  return (data as CompressedTexture | undefined)?.kind === 'compressed';
}

export function compressedTextureBytes(texture: CompressedTexture): number {
  return texture.levels.reduce((sum, level) => sum + level.byteLength, 0);
}
