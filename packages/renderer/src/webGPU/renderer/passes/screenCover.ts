import type { ScreenCover } from '../../../frame/types';

// ScreenCoverParams (core/screen_cover_types.wgsl)
export const SCREEN_COVER_FLOATS = 8;

/**
 * Packs a cover over a `width` × `height` screen, the bars to whole pixels and even on both
 * sides. False when it would leave the picture as it is.
 */
export function packScreenCover(
  out: Float32Array,
  cover: ScreenCover | undefined,
  width: number,
  height: number,
): boolean {
  if (!cover) return false;
  const fade = Math.min(Math.max(cover.fade, 0), 1);
  let barX = 0;
  let barY = 0;
  if (cover.aspect !== undefined && cover.aspect > 0) {
    barX = Math.max(Math.round((width - height * cover.aspect) / 2), 0);
    barY = Math.max(Math.round((height - width / cover.aspect) / 2), 0);
  }
  out.set(cover.color, 0);
  out[3] = fade;
  out[4] = barX;
  out[5] = barY;
  out[6] = width - barX;
  out[7] = height - barY;
  return fade > 0 || barX > 0 || barY > 0;
}
