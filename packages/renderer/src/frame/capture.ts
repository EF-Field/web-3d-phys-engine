/**
 * What a captured picture is drawn against. `scene` is the frame as it is; `transparent` and
 * `key` draw the scene without its background (no sky, the far plane left empty) and keep what
 * the geometry covered, the glow of effects and bloom included, as the picture's alpha:
 * `transparent` exports that alpha, `key` lays the picture over a flat key colour for chroma
 * keying in an editor that cannot read alpha.
 */
export type CaptureBackground =
  | { kind: 'scene' }
  | { kind: 'transparent' }
  /** The key colour as encoded sRGB, 0..1 per channel (#00B140 is [0, 0.69, 0.25]) */
  | { kind: 'key'; color: readonly [number, number, number] };

export const CAPTURE_QUALITIES = ['geometry', 'standard', 'full'] as const;

/**
 * How much of the picture a capture draws. `full` is the interactive chain, temporal AA
 * included; `standard` is one frame with FXAA when the scene uses temporal AA, bloom and
 * sharpening, without depth of field or exposure metering; `geometry` drops all of those,
 * leaving the scene's shaded geometry for shape and silhouette checks. Only `full` waits for
 * the temporal history to converge, so lower qualities also skip those otherwise idle frames.
 */
export type CaptureQuality = (typeof CAPTURE_QUALITIES)[number];

/** One captured frame: encoded sRGB RGBA8, straight (not premultiplied) alpha, rows packed. */
export interface CapturedFrame {
  width: number;
  height: number;
  data: Uint8Array;
}

/** True when the background is drawn without the scene's own (the matte the post chain keeps). */
export function isMatteBackground(background: CaptureBackground): boolean {
  return background.kind !== 'scene';
}
