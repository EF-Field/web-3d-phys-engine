// How the character screen's picture is finished (hgrp-cook character-volume,
// `_global/charInfoVolume.json`): its post-processing volume as authored — colours as stored,
// sliders in their own ranges, the bloom threshold in gamma. readers/characterVolume.ts translates
// it into the engine's settings. A section is absent when the volume has it off.

export const HGRP_CHARACTER_VOLUME_SCHEMA = 1;

type Vec2 = [number, number];
type Vec3 = [number, number, number];
type Vec4 = [number, number, number, number];

export interface HGRPCharacterVolume {
  schemaVersion: number;
  grading?: {
    /** Stops */
    postExposure: number;
    /** -100 .. 100 */
    contrast: number;
    /** Gamma colour */
    colorFilter: Vec3;
    /** Degrees */
    hueShift: number;
    /** -100 .. 100 */
    saturation: number;
  };
  /** Shadows / midtones / highlights: each a gamma colour and a weight (w, -1 .. 1) */
  tones?: {
    shadows: Vec4;
    midtones: Vec4;
    highlights: Vec4;
    /** Luma over which the shadows fade out (x..y) and the highlights fade in (z..w) */
    limits: Vec4;
  };
  bloom?: {
    /** Gamma */
    threshold: number;
    intensity: number;
    /** 0..1 slider */
    scatter: number;
    /** Gamma colour */
    tint: Vec3;
    /** Present when characters bloom by their own extraction */
    character?: { threshold: number; intensity: number; softness: number };
  };
  vignette?: {
    /** Gamma colour */
    color: Vec3;
    center: Vec2;
    intensity: number;
    smoothness: number;
    roundness: number;
    rounded: boolean;
  };
  /** Metered, or a fixed compensation in stops */
  exposure?:
    | {
        metered: {
          compensation: number;
          /** The shares of the metered pixels left out, darkest and brightest */
          ignored: Vec2;
          speedUp: number;
          speedDown: number;
        };
      }
    | { compensation: number };
  /** Present only when active: the screen's sharpening */
  sharpen?: { mode: number; intensity: number; range: number; threshold: number };
  /** The character lighting overrides, only those the volume sets */
  character?: Record<string, number | number[]>;
  /**
   * The character screen's reflection cubemap, baked like a cutscene sky's: `file` relative to
   * `_global/`, faces of `size` texels over `mips` levels
   */
  reflection?: { file: string; size: number; mips: number };
}
