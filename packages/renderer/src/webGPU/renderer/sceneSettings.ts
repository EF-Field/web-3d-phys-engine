import { sceneEnvironment } from './sceneEnvironment';
import type { SceneLightCounts } from './sceneLights';
import { sceneWeather } from './sceneWeather';
import { sceneExposure } from './autoExposure';

// Global scene presentation controls, mutated by stages and the calibration GUI
// (module-scoped singleton, same rule as gradingSettings — pass-level state that belongs
// to no material or entity).
// Which anti-aliasing stages close the post chain (renderer renderTick): TAA accumulates
// jittered frames into a history, FXAA is a single-frame edge filter; both together softens
// most, none presents the tonemap output as is.
export type AntiAliasingMode = 'off' | 'fxaa' | 'taa' | 'taa+fxaa';
// The tone curve and display encode of the tonemap pass (passes/tonemap.wgsl). 'aces': the
// modified ACES fit baked into the color LUT, then the sRGB piecewise encode. 'kuro': Wuthering
// Waves' r.KuroTonemapping = 3 — a Hable-form curve on the exposed, bloomed color ahead of the
// LUT (which then holds the grading alone), then a pure 2.2 power encode (r.TonemapperGamma=2.2).
export type TonemapMode = 'aces' | 'kuro';

export const sceneSettings = {
  // The reference pipeline resolves with TAAU (renderpipeline.json m_desktopTAAUSettings: scale 1,
  // history 0.95 / 0.85 in motion), which reprojects characters by their motion vectors, as ours
  // does through the depth prepass's velocity target.
  antiAliasing: 'taa' as AntiAliasingMode,

  // Linear-light multiplier on the HDR scene color: a pre-exposure (_ExposureWithMiscParams.y),
  // which the forward pass multiplies into every stored pixel and whose value the export does not
  // carry. It therefore sits AHEAD of the bloom — the bloom thresholds exposed color, as URP's
  // prefilter reads the pre-exposed target — and the bloom and tonemap passes apply it wherever
  // they read the stored color (equivalent to the forward pass writing it, without touching every
  // material shader). The curve is a modified ACES fit, ACES_MODIFIED (passes/color_lut.wgsl), middle
  // grey 0.18 -> 0.10 display-linear; 2.0 puts the mid-tones where the previous Narkowicz curve had
  // them at 1.0 (its 0.4 and this curve's 0.8 both land near 0.54), so the lighting calibrated
  // against that curve carries over.
  exposure: 2.0,

  tonemap: 'aces' as TonemapMode,

  // Background of the HDR scene target, in LINEAR light — it runs through exposure x ACES
  // and the sRGB encode like every shaded pixel. Default black; showcase stages set a
  // bright studio grey so the character can be compared against reference renders.
  clearColor: [0, 0, 0] as [number, number, number],

  // The one directional key light the NPR shading reads (n.l, SDF threshold, spec half vector, rim
  // light side), uploaded once per frame in the group-3 SceneLighting uniform. Both are bound
  // per frame at run time and neither is in the export (guess ledger A1, hgrp-shading-model §10):
  // the direction defaults to `_CharacterParams11.xyz`, the character light the shader substitutes
  // for the scene light — 30° elevation, 30° to the character's left — with the x sign to be
  // confirmed against the converted model's handedness; the color and intensity
  // (`DirectionalLightCustomData1`) are calibrated against reference renders. Everything else the
  // lighting reads is a captured constant (the HGRP family's lighting/hgrp_lighting.wgsl), not a knob — except the
  // environment's level below, which the authored scenes take from the scene probe.
  //
  // The intensity is the term that carries the whole picture's level, and it is the only one that
  // lifts skin and cloth together: light(N) = P0.y (luma(Lc) + hemi(N) x ambient), and the skin
  // variant's hemisphere is a constant 0.725 (it reads the horizontal normal, hgrp-shading-model
  // §2) while cloth's runs to 2.0, so raising the ambient instead brightens up-facing cloth three
  // times as much as skin.
  lightDirection: [-0.433, 0.5, 0.75] as [number, number, number], // toward the light, world space
  lightColor: [1, 1, 1] as [number, number, number],
  lightIntensity: 1,
  // The environment's level: the ambient intensity the probe path yields — the scene probe's peak
  // irradiance x _EnvironmentGlobalParams0.x (hgrp-shading-model §1.4), scene-dependent and not in
  // the export. The baked environment (renderer/sceneEnvironment.ts) supplies the shape and color;
  // the shading scales it so this is the intensity, and the IBL reflects the same scaled
  // environment. The shader clamps it to [0, 1.5] for the diffuse ambient and to [0.5, 1.5] for the
  // IBL. At the ceiling the hemisphere term more than doubles light(N) from a side-facing to an
  // up-facing surface, which the reference frame's mid-grey quilted lining rules out.
  ambientIntensity: 0.5,
  // The environment term's tint where the scene authors it instead of leaving it to the probe:
  // one for skin and one for everything else, each a hue at the value that keeps a saturated
  // tint from darkening. The lit side then whitens it, so it colours the shadow side alone.
  // null takes the tint from the baked probe.
  ambientTint: null as null | {
    base: [number, number, number];
    skin: [number, number, number];
  },

  // World units per metre of the authored world: the scale a stage lays its world out at. The
  // effect shaders' lengths are metres (core/hgrp_vfx_common.wgsl hgrp_vfx_units_per_metre).
  worldUnitsPerMetre: 1,

  // Seconds the group-0 time uniform reports instead of the wall clock, with a zero delta:
  // freezes time-driven shading (scrolling VFX) so a captured frame is reproducible.
  // undefined runs the real clock.
  shaderClock: undefined as number | undefined,

  // Character self-shadow (passes/CharacterShadowPass.ts). The character shading multiplies its
  // lighting ceiling by `_ScreenSpaceShadowMask.y`, so a character's own shadows — hair on the
  // face, a sleeve on an arm — enter through that term; the captured frame turns the
  // DIRECTIONAL shadow off for characters (`_CharacterParams1.z = 1`), so this is the only
  // shadow a character has.
  shadow: {
    enabled: true,
    // Offset of the lookup toward the light, in the light volume's normalized depth, against
    // surface acne; scaled up toward grazing incidence by the lookup's slope term
    depthBias: 0.0015,
    // Normal offset in shadow-map texels: walks the lookup off the surface it belongs to,
    // which removes the acne a flat depth bias cannot without detaching contact shadows
    normalBias: 1.5,
    // 0 leaves the shading unshadowed, 1 applies the map as sampled
    strength: 1,
  },

  // Scene shadow (passes/SceneShadowPass.ts): the key light's shadow on the scenery and the
  // other Default Lit surfaces, cast by the scenery (the characters cast from their own map), over the camera's near
  // range. Lengths are metres of the authored world (worldUnitsPerMetre converts them).
  sceneShadow: {
    enabled: true,
    // How far from the camera the map reaches
    distance: 30,
    // How far beyond the camera's range, toward the light, a caster may stand and still cast
    // into it (a roof above the view)
    casterReach: 40,
    // Lookup offsets against acne: toward the light in metres, along the normal in texels
    depthBias: 0.03,
    normalBias: 1.5,
    strength: 1,
    // The characters' shadow where the key light does not reach (a room, under a roof): the share
    // it takes of the light that is there
    fillStrength: 0.6,
  },

  // Material debug view (generated/hgrp_debug_<permutation>.wgsl): show one texture slot of
  // every HGRP material instead of its shading, so what each map controls can be seen on the
  // mesh. 'off' = shade normally. Materials whose permutation does not bind the slot show
  // magenta — that absence is information too.
  //
  // Frame debug views (renderer/passes/DebugViewPass.ts), for seeing what a knob does rather
  // than what a map holds — each presents one of the frame's intermediate textures in place
  // of the picture: 'bloom' a level of the bloom chain (bloomLevel; 0 is what the composite
  // adds), 'luminance' the exposed luminance as a heat ramp with a white contour where the
  // bloom threshold is crossed, 'stencil' the stencil groups one hue each, 'diff' the
  // difference against the frame it was switched on at, around mid grey and amplified by
  // diffGain (flat grey = unchanged, lighter/darker = a knob moved the level, tinted = it
  // moved the colour). The material view takes precedence while a slot is selected.
  //
  // The lighting term view (core/hgrp_debug.wgsl hgrp_debug_term_view) replaces each HGRP
  // pixel with one term of its shading — the character's shadow, the lighting ceiling, the
  // diffuse shade, the key light's specular or the IBL — scaled by termGain; it takes
  // precedence over the material view.
  //
  // The material view and the term view are the material family's (its debug fragment switches
  // on these indices): `slot` the texture slot's index in the family's slot table (-1 shades
  // normally), `channel` how the slot's channels show, `term` the lighting term (0 = none).
  debugView: {
    slot: -1,
    channel: 5,
    term: 0,
    termGain: 1,
    view: 'off' as DebugViewMode,
    bloomLevel: 0,
    diffGain: 8,
  },
};

export const DEBUG_VIEW_MODES = ['off', 'bloom', 'luminance', 'stencil', 'diff'] as const;
export type DebugViewMode = (typeof DEBUG_VIEW_MODES)[number];
// What the debug view pass shows this frame: the material view when a slot is selected, else
// the frame view; 'off' means the production chain presents
export type ActiveDebugView = DebugViewMode | 'material';

export const MATERIAL_DEBUG_VIEW_BYTE_SIZE = 16;

export function packMaterialDebugView(out: Float32Array = new Float32Array(4)): Float32Array {
  out[0] = sceneSettings.debugView.slot;
  out[1] = sceneSettings.debugView.channel;
  out[2] = sceneSettings.debugView.term;
  out[3] = sceneSettings.debugView.termGain;
  return out;
}

export function isMaterialDebugViewOn(): boolean {
  return sceneSettings.debugView.slot >= 0 || sceneSettings.debugView.term !== 0;
}

export function activeDebugView(): ActiveDebugView {
  return isMaterialDebugViewOn() ? 'material' : sceneSettings.debugView.view;
}

// SceneLighting uniform block (core/uniforms.wgsl): three vec4s, the character shadow map's
// light view-projection (a mat4), two shadow parameter rows, the frame row, then the scene shadow
// map's view-projection and its two parameter rows, in struct order.
export const SCENE_LIGHTING_BYTE_SIZE = 288;

// What the shading needs to look a shadow map up with
export interface ShadowLookup {
  lightViewProj: ArrayLike<number>;
  params: readonly [number, number, number, number];
  lookupOffsets: readonly [number, number];
  // Of the scene's: sceneSettings.sceneShadow.fillStrength, 0 without characters in their map
  fillStrength?: number;
}

export function packSceneLighting(
  out: Float32Array = new Float32Array(SCENE_LIGHTING_BYTE_SIZE / 4),
  lightCounts: SceneLightCounts = { family: 0, scenery: 0 },
  shadow?: ShadowLookup,
  ditherFrame = 0,
  sceneShadow?: ShadowLookup,
  // What the environment lets through of the key light, per channel
  keyLight: ArrayLike<number> = [1, 1, 1],
): Float32Array {
  const [dx, dy, dz] = sceneSettings.lightDirection;
  const len = Math.hypot(dx, dy, dz) || 1;
  out.set([dx / len, dy / len, dz / len, 0], 0);
  for (let i = 0; i < 3; i++) {
    out[4 + i] = sceneSettings.lightColor[i] * keyLight[i] * sceneSettings.lightIntensity;
  }
  out[7] = sceneSettings.ambientIntensity;
  const yaw = (sceneEnvironment.yaw * Math.PI) / 180;
  out.set([Math.cos(yaw), Math.sin(yaw), sceneExposure(), lightCounts.family], 8);
  if (shadow) {
    out.set(shadow.lightViewProj as ArrayLike<number>, 12);
    out.set(shadow.params, 28);
    out.set([...shadow.lookupOffsets, 0, 0], 32);
  } else {
    out.fill(0, 12, 36);
  }
  out.set(
    [
      ditherFrame,
      sceneWeather.textureTiling,
      sceneSettings.worldUnitsPerMetre,
      lightCounts.scenery,
    ],
    36,
  );
  if (sceneShadow) {
    out.set(sceneShadow.lightViewProj, 40);
    out.set(sceneShadow.params, 56);
    out.set([...sceneShadow.lookupOffsets, sceneShadow.fillStrength ?? 0, 0], 60);
  } else {
    out.fill(0, 40, 64);
  }
  const tint = sceneSettings.ambientTint;
  if (tint) {
    out.set([...tint.base, 1], 64);
    out.set([...tint.skin, 0], 68);
  } else {
    out.fill(0, 64, 72);
  }
  return out;
}
