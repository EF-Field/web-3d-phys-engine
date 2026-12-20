import { paramDefaults, type ParamSchema, type ParamValues } from '../../../params/schema';

// The grading stages of the reference LUT builder, in its order (learnings color-pipeline
// "游戏 tonemap"): white balance in LMS, contrast in ACEScc, then in AP1 the color filter, split
// toning, shadows / midtones / highlights, lift / gamma / gain and hue / saturation, ahead of the tone curve. Every field defaults
// to its stage's identity. The fields the reference feeds its shader directly (contrast, color
// filter, split toning, shadows / midtones / highlights, lift / gamma / gain, hue shift, saturation) are kept in that
// shader-ready form, so a captured `_ColorGradingCB_*` value transfers as is.
export const GRADING_PARAMS = {
  temperature: { type: 'f32', default: 0, min: -100, max: 100, step: 1 },
  tint: { type: 'f32', label: 'gradingTint', default: 0, min: -100, max: 100, step: 1 },
  // A multiplier about ACEScc mid grey
  contrast: { type: 'f32', default: 1, min: 0, max: 2, step: 0.01 },
  // A linear multiplier in AP1: ahead of the curve it moves the mid-tones while a bright pixel
  // still bleaches toward white
  colorFilter: { type: 'color', default: [1, 1, 1] },
  // Soft-light blend colours, mid grey for none: the shadows' weighted by 1 - luma, the
  // highlights' by luma, luma shifted by the balance
  splitShadows: { type: 'color', default: [0.5, 0.5, 0.5] },
  splitHighlights: { type: 'color', default: [0.5, 0.5, 0.5] },
  splitBalance: { type: 'f32', default: 0, min: -1, max: 1, step: 0.01 },
  // Linear multipliers weighted by AP1 luma: shadows fade out over limits.xy, highlights fade in
  // over limits.zw, midtones take the rest
  shadows: { type: 'vec3', default: [1, 1, 1], min: 0, max: 2, step: 0.005 },
  midtones: { type: 'vec3', default: [1, 1, 1], min: 0, max: 2, step: 0.005 },
  highlights: { type: 'vec3', default: [1, 1, 1], min: 0, max: 2, step: 0.005 },
  toneLimits: { type: 'vec4', default: [0, 0.3, 0.55, 1], min: 0, max: 1, step: 0.01 },
  // c * gain + lift, then raised to the gamma exponent per channel
  lift: { type: 'vec3', default: [0, 0, 0], min: -1, max: 1, step: 0.005 },
  gamma: { type: 'vec3', default: [1, 1, 1], min: 0.2, max: 5, step: 0.01 },
  gain: { type: 'vec3', label: 'gradingGain', default: [1, 1, 1], min: 0, max: 4, step: 0.01 },
  // In turns of the hue circle
  hueShift: { type: 'f32', default: 0, min: -0.5, max: 0.5, step: 0.005 },
  // A multiplier about the AP1 luma
  saturation: { type: 'f32', default: 1, min: 0, max: 2, step: 0.01 },
} as const satisfies ParamSchema;

export type GradingSettings = ParamValues<typeof GRADING_PARAMS>;

// Mutated by the calibration GUI; the tonemap pass rebakes its LUT when a value changes
export const gradingSettings: GradingSettings = paramDefaults(GRADING_PARAMS);
