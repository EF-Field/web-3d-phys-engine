// A texture registered as its texels, uploaded as they are, in a format no image file carries: a
// table a shader reads with textureLoad (a vertex animation's frames), a reflection cubemap,
// a light volume.
export interface RawTexture {
  readonly kind: 'raw';
  readonly format: GPUTextureFormat;
  readonly width: number;
  readonly height: number;
  readonly bytesPerTexel: number;
  /**
   * Rows top to bottom, tightly packed. A cube holds its six faces (+x −x +y −y +z −z) one after
   * the other, level after level.
   */
  readonly data: Uint8Array;
  readonly cube?: boolean;
  /** Makes it a 3D texture of so many slices, one after the other in `data`; one level. */
  readonly depth?: number;
  /** How many mip levels `data` holds; one when absent. */
  readonly levels?: number;
}

export function isRawTexture(data: unknown): data is RawTexture {
  return (data as RawTexture | undefined)?.kind === 'raw';
}
