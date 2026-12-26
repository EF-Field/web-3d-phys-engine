import { paramDefaults, type ParamSchema } from '@renderer/params/schema';

// The values the shader dump does not hold, the same for every wuwa material: the deferred toon
// pass's light inputs (View cb1[261..262] in 2.4.0, written from the SkyLight's Kuro character
// fields; the character screen's values, wuwa kb design/render-pipeline/lighting.md §3.1, §7.3)
// and the outline's pixel floor. Declared
// once: the material blocks take these definitions as their fields (params.ts), the binder writes
// the live values on every frame and the inspector derives its controls from the schema, so a
// value tuned against a game screenshot shows on the next frame.
export const WUWA_CALIBRATION = {
  // C_lit, KuroCharacterMainLightColor: on the character screen (UI_SKY2, CustomCharacterLighting
  // Intensity 1) it is CharacterMainLightColor, overridden but not serialised, so the C++ default,
  // taken as white (the 2.4.0 outdoor capture held 0.922, 0.921, 0.895); the scene's key light
  // color scales it
  character_light: { type: 'color', default: [1, 1, 1], label: 'characterLight' },
  // C_rim, KuroCharacterRimColor of the character screen (UI_SKY2): HDR and blue, so a vector
  // and not a colour, whose picker holds [0, 1]
  character_rim: {
    type: 'vec3',
    default: [2.6, 3.45464, 4.0],
    min: 0,
    max: 8,
    step: 0.01,
    label: 'characterRim',
  },
  // KuroCharRimDir of the character screen (UI_SKY2), toward the rim light in our frame: elevation
  // 30°, the screen's character facing UE −X turned to ours, +Z (a +90° turn about Y). The key
  // light is another direction (GlobalCharacterDebugLightDirection, the scene's light)
  rim_direction: {
    type: 'vec3',
    default: [-0.496732, 0.5, 0.709406],
    min: -1,
    max: 1,
    step: 0.01,
    label: 'rimDirection',
  },
  // C_amb, KuroCharacterAmbientColor of the character screen (UI_SKY2)
  character_ambient: { type: 'color', default: [0.3, 0.405086, 0.5], label: 'characterAmbient' },
  ambient_intensity: {
    type: 'f32',
    default: 1,
    min: 0,
    max: 2,
    step: 0.01,
    label: 'ambientIntensity',
  },
  // cb1[260].x x 0.5: the key light's share through the shadow color on the shadow side
  shadow_light_share: {
    type: 'f32',
    default: 0.5,
    min: 0,
    max: 1,
    step: 0.01,
    label: 'shadowLightShare',
  },
  // K.y of the deferred pass (cb1[260].y, 2.4.0 outdoor capture): how far a cast shadow dims
  cast_shadow_weight: {
    type: 'f32',
    default: 0.65,
    min: 0,
    max: 1,
    step: 0.01,
    label: 'castShadowWeight',
  },
  // GlobalTimeHour, the hour the starry sky reads (M_Char_Com_Special): between 6 and 19 its sparks
  // brighten and its stars go out. No data holds the character screen's hour; taken as night
  time_of_day: {
    type: 'f32',
    default: 0,
    min: 0,
    max: 24,
    step: 0.5,
    label: 'timeOfDay',
  },
  // K (View[279].y, a Kuro view constant no asset or capture holds) at a 1080-pixel-high view:
  // the outline's floor in pixels, scaled with the view's height
  outline_pixel_scale: {
    type: 'f32',
    default: 1.5,
    min: 0,
    max: 4,
    step: 0.05,
    label: 'outlinePixelScale',
  },
} as const satisfies ParamSchema;

export type WuwaCalibrationName = keyof typeof WUWA_CALIBRATION;

/** Calibration values: a family instance's live block (WuwaRenderSettings.calibration). */
export type WuwaCalibrationValues = Record<WuwaCalibrationName, number | readonly number[]>;

export function wuwaCalibrationDefaults(): WuwaCalibrationValues {
  return paramDefaults(WUWA_CALIBRATION) as WuwaCalibrationValues;
}

/** Puts a calibration block back to its defaults, in place. */
export function resetWuwaCalibration(values: WuwaCalibrationValues): void {
  Object.assign(values, wuwaCalibrationDefaults());
}
