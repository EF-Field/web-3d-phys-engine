import type { CameraData, SceneScreenEffects, SceneScreenMaterial } from '../../frame/types';
import type { Vec3 } from '../../types/base';
import { sceneEnvironment } from './sceneEnvironment';
import { sceneWeather } from './sceneWeather';

// Global scene presentation controls, mutated by stages and the calibration GUI
// (module-scoped singleton, same rule as tonemapSettings — pass-level state that belongs
// to no material or entity).
// Which anti-aliasing stages close the post chain (renderer renderTick): TAA accumulates
// jittered frames into a history, FXAA is a single-frame edge filter; both together softens
// most, none presents the tonemap output as is.
export type AntiAliasingMode = 'off' | 'fxaa' | 'taa' | 'taa+fxaa';

export const sceneSettings = {
  // The reference pipeline resolves with TAAU (renderpipeline.json m_desktopTAAUSettings: scale 1,
  // history 0.95 / 0.85 in motion), which reprojects characters by their motion vectors. Our TAA
  // has no velocity buffer, so an animated character smears through its history; FXAA is the
  // default until per-object motion vectors exist.
  antiAliasing: 'fxaa' as AntiAliasingMode,

  // Linear-light multiplier on the HDR scene color: a pre-exposure (_ExposureWithMiscParams.y),
  // which the forward pass multiplies into every stored pixel and whose value the export does not
  // carry. It therefore sits AHEAD of the bloom — the bloom thresholds exposed color, as URP's
  // prefilter reads the pre-exposed target — and the bloom and tonemap passes apply it wherever
  // they read the stored color (equivalent to the forward pass writing it, without touching every
  // material shader). The curve is a modified ACES fit, ACES_MODIFIED (passes/tonemap.wgsl), middle
  // grey 0.18 -> 0.10 display-linear; 2.0 puts the mid-tones where the previous Narkowicz curve had
  // them at 1.0 (its 0.4 and this curve's 0.8 both land near 0.54), so the lighting calibrated
  // against that curve carries over.
  exposure: 2.0,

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

// Auto-tinted shadow helper: preserves hue & saturation
// while normalizing HSV value to 2 / (2 - S) so a saturated shadow tint never darkens.
function autoTintColor(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const s = max > 1e-6 ? delta / max : 0;
  let h = 0;
  if (delta > 1e-6) {
    if (max === r) h = ((g - b) / delta) % 6;
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
    h /= 6;
    if (h < 0) h += 1;
  }
  const v = 2 / (2 - s);
  const h6 = h * 6;
  const sector = Math.floor(h6) % 6;
  const f = h6 - Math.floor(h6);
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  switch (sector) {
    case 0: return [v, t, p];
    case 1: return [q, v, p];
    case 2: return [p, v, t];
    case 3: return [p, q, v];
    case 4: return [t, p, v];
    default: return [v, p, q];
  }
}

// SceneLighting uniform block (core/uniforms.wgsl): three vec4s, the character shadow map's
// light view-projection (a mat4), two shadow parameter rows, the frame row, the scene shadow
// map's view-projection and its two parameter rows, plus eight character VFXPP/volume rows.
export const SCENE_LIGHTING_BYTE_SIZE = 384;

// What the shading needs to look a shadow map up with
export interface ShadowLookup {
  lightViewProj: ArrayLike<number>;
  params: readonly [number, number, number, number];
  lookupOffsets: readonly [number, number];
}

function isWhiteRgb(c: Vec3): boolean {
  return Math.abs(c[0] - 1) < 1e-4 && Math.abs(c[1] - 1) < 1e-4 && Math.abs(c[2] - 1) < 1e-4;
}

/**
 * Camera-relative character light vector for charMainLightMode = 1:
 * rotates the camera's forward axis by Euler(pitchDeg, yawDeg, 0) in camera space and negates it
 * so the returned vector points toward the key light in world space.
 */
export function cameraFollowLightDirection(
  camera: CameraData,
  bias: readonly [number, number],
): Vec3 {
  const rad = Math.PI / 180;
  const px = bias[0] * rad;
  const py = bias[1] * rad;
  const cosX = Math.cos(px);
  const sinX = Math.sin(px);
  const cosY = Math.cos(py);
  const sinY = Math.sin(py);

  // Extract orthonormal camera right, up, back (-forward) from inverseViewMatrix when populated,
  // falling back to camera vectors when tests construct partial CameraData.
  const inv = camera.inverseViewMatrix;
  const invLen = inv ? Math.hypot(inv[0], inv[1], inv[2]) : 0;
  let rx: number, ry: number, rz: number;
  let ux: number, uy: number, uz: number;
  let bx: number, by: number, bz: number;
  if (invLen > 1e-5) {
    rx = inv[0];
    ry = inv[1];
    rz = inv[2];
    ux = inv[4];
    uy = inv[5];
    uz = inv[6];
    bx = inv[8];
    by = inv[9];
    bz = inv[10];
  } else {
    const fl = Math.hypot(camera.forward[0], camera.forward[1], camera.forward[2]) || 1;
    const fx = camera.forward[0] / fl;
    const fy = camera.forward[1] / fl;
    const fz = camera.forward[2] / fl;
    bx = -fx;
    by = -fy;
    bz = -fz;
    const rl = Math.hypot(camera.right[0], camera.right[1], camera.right[2]) || 1;
    rx = camera.right[0] / rl;
    ry = camera.right[1] / rl;
    rz = camera.right[2] / rl;
    // up = right x forward (in right-handed basis where right x up = back = -forward)
    ux = ry * fz - rz * fy;
    uy = rz * fx - rx * fz;
    uz = rx * fy - ry * fx;
  }

  const lx = -sinY * cosX;
  const ly = sinX;
  const lz = cosY * cosX;
  const dx = rx * lx + ux * ly + bx * lz;
  const dy = ry * lx + uy * ly + by * lz;
  const dz = rz * lx + uz * ly + bz * lz;
  const len = Math.hypot(dx, dy, dz) || 1;
  return [dx / len, dy / len, dz / len];
}

/** Effective world-space direction toward the character key light (respects active VFXPP / volume override). */
export function effectiveCharacterLightDirection(
  screenEffects?: SceneScreenEffects,
  camera?: CameraData,
): Vec3 {
  const cdl = screenEffects?.characterDirectionalLight?.active
    ? screenEffects.characterDirectionalLight
    : undefined;
  const cv = screenEffects?.characterVolume?.active ? screenEffects.characterVolume : undefined;
  const cdlWins = Boolean(cdl && (!cv || (cdl.priority ?? 0) >= (cv.priority ?? 0)));
  if (cdlWins && cdl) {
    return cdl.direction;
  }
  if (cv?.charMainLightControl && cv.charMainLightMode === 1 && camera) {
    return cameraFollowLightDirection(camera, cv.cameraFollowBias ?? [0, 0]);
  }
  return sceneSettings.lightDirection;
}

export function packSceneLighting(
  out: Float32Array = new Float32Array(SCENE_LIGHTING_BYTE_SIZE / 4),
  lightCount = 0,
  shadow?: ShadowLookup,
  ditherFrame = 0,
  sceneShadow?: ShadowLookup,
  screenEffects?: SceneScreenEffects,
  camera?: CameraData,
  // What the environment lets through of the key light, per channel
  keyLight: ArrayLike<number> = [1, 1, 1],
): Float32Array {
  const cdl = screenEffects?.characterDirectionalLight?.active
    ? screenEffects.characterDirectionalLight
    : undefined;
  const cv = screenEffects?.characterVolume?.active ? screenEffects.characterVolume : undefined;
  const crl = screenEffects?.characterRimLight?.active
    ? screenEffects.characterRimLight
    : undefined;
  const cdlWins = Boolean(cdl && (!cv || (cdl.priority ?? 0) >= (cv.priority ?? 0)));
  const activeCdl = cdlWins ? cdl : undefined;
  const activeCv = !cdlWins ? cv : undefined;

  const [dx, dy, dz] = effectiveCharacterLightDirection(screenEffects, camera);
  const len = Math.hypot(dx, dy, dz) || 1;
  // light_dir.w = 1 when key light color/ramp/ambient override is active
  const hasOverrideColor = Boolean(activeCdl || activeCv?.lightColor);
  out.set([dx / len, dy / len, dz / len, hasOverrideColor ? 1 : 0], 0);
  // Character Volume ColorParameters are passed in their stored RGBA values without extra gamma
  // conversion; charIgnoreSceneEnv substitutes 1.0 for both scene directional light intensity
  // and scene environment multiplier.
  const ignoreSceneEnv = activeCdl ? activeCdl.ignoreSceneEnv : Boolean(activeCv?.ignoreSceneEnv);
  const keyScale = ignoreSceneEnv ? 1 : sceneSettings.lightIntensity;
  const lc = activeCdl
    ? activeCdl.lightColor
    : (activeCv?.lightColor ?? sceneSettings.lightColor);
  for (let i = 0; i < 3; i++) {
    const envKey = ignoreSceneEnv ? 1 : keyLight[i];
    out[4 + i] = lc[i] * envKey * keyScale;
  }
  const baseAmbient = ignoreSceneEnv
    ? 1
    : (activeCv?.ambientBaseIntensity ?? sceneSettings.ambientIntensity);
  out[7] = baseAmbient;
  const yaw = (sceneEnvironment.yaw * Math.PI) / 180;
  out.set([Math.cos(yaw), Math.sin(yaw), sceneSettings.exposure, lightCount], 8);
  if (shadow) {
    out.set(shadow.lightViewProj as ArrayLike<number>, 12);
    out.set(shadow.params, 28);
    out.set([...shadow.lookupOffsets, 0, 0], 32);
  } else {
    out.fill(0, 12, 36);
  }
  out.set([ditherFrame, sceneWeather.textureTiling, sceneSettings.worldUnitsPerMetre, 0], 36);
  if (sceneShadow) {
    out.set(sceneShadow.lightViewProj, 40);
    out.set(sceneShadow.params, 56);
    out.set([...sceneShadow.lookupOffsets, 0, 0], 60);
  } else {
    out.fill(0, 40, 64);
  }
  // Character directional light & Character Volume overrides:
  // char_light_params = (rampBias, specularMultiplier, shadowMultiplier [m_Contrast], lightingMultiplier [m_Intensity])
  if (activeCdl) {
    out.set(
      [activeCdl.rampBias, activeCdl.specularIntensity, activeCdl.contrast, activeCdl.intensity],
      64,
    );
    const tintControl = activeCdl.ignoreSceneShadow ? 1 : 0;
    const clothTintSrc = activeCdl.customShadowTint
      ? activeCdl.customShadowTintColor
      : activeCdl.lightColor;
    const skinTintSrc = activeCdl.customShadowTint
      ? activeCdl.customShadowSkinTintColor
      : activeCdl.lightColor;
    const clothTint = tintControl
      ? autoTintColor(clothTintSrc[0], clothTintSrc[1], clothTintSrc[2])
      : [1, 1, 1];
    const skinTint = tintControl
      ? autoTintColor(skinTintSrc[0], skinTintSrc[1], skinTintSrc[2])
      : [1, 1, 1];
    out.set([clothTint[0], clothTint[1], clothTint[2], tintControl], 68);
    out.set(
      [
        activeCdl.skinLightColor[0] * keyScale,
        activeCdl.skinLightColor[1] * keyScale,
        activeCdl.skinLightColor[2] * keyScale,
        activeCdl.faceSdfBias,
      ],
      72,
    );
    out.set([skinTint[0], skinTint[1], skinTint[2], crl ? crl.rimFaceSuppression : 0], 76);
  } else if (activeCv) {
    const shadowMul = activeCv.contrast ?? activeCv.envLightMultiplier ?? 0.8;
    out.set(
      [
        activeCv.rampBias ?? -0.4,
        activeCv.specularIntensity ?? 1,
        shadowMul,
        activeCv.intensity ?? 0.9,
      ],
      64,
    );
    const hasTint = Boolean(
      activeCv.ignoreSceneShadow ||
        (activeCv.shadowTintColor && !isWhiteRgb(activeCv.shadowTintColor)) ||
        (activeCv.skinShadowTintColor && !isWhiteRgb(activeCv.skinShadowTintColor)),
    );
    const clothSrc = activeCv.shadowTintColor ?? [1, 1, 1];
    const skinSrc = activeCv.skinShadowTintColor ?? [1, 1, 1];
    const clothTint = hasTint
      ? autoTintColor(clothSrc[0], clothSrc[1], clothSrc[2])
      : [1, 1, 1];
    const skinTint = hasTint ? autoTintColor(skinSrc[0], skinSrc[1], skinSrc[2]) : [1, 1, 1];
    out.set([clothTint[0], clothTint[1], clothTint[2], hasTint ? 1 : 0], 68);
    const slc = activeCv.skinLightColor ?? lc;
    out.set([slc[0] * keyScale, slc[1] * keyScale, slc[2] * keyScale, 0], 72);
    out.set([skinTint[0], skinTint[1], skinTint[2], crl ? crl.rimFaceSuppression : 0], 76);
  } else {
    out.set([-0.4, 1, 0.8, 0.9], 64);
    out.set([1, 1, 1, 0], 68);
    out.set([out[4], out[5], out[6], 0], 72);
    out.set([1, 1, 1, crl ? crl.rimFaceSuppression : 0], 76);
  }
  // Character rim light overrides:
  // HGCharacterVolume.GetCharAutoRimVector & GetCharFaceRimVector; raw Color.op_Implicit)
  if (crl && crl.rimIntensity > 0) {
    const rimRad = crl.rimAngle * Math.PI * 2 - Math.PI;
    out.set(
      [
        crl.rimLightColor[0] * crl.rimIntensity,
        crl.rimLightColor[1] * crl.rimIntensity,
        crl.rimLightColor[2] * crl.rimIntensity,
        crl.rimWidth,
      ],
      80,
    );
    out.set(
      [Math.sin(rimRad), Math.cos(rimRad), crl.rimAlbedo, crl.rimMode ? 1 : 0],
      84,
    );
  } else {
    out.fill(0, 80, 88);
  }
  // Face rim vector azimuth/cosine layout: (-sin(a*pi), 0.001, -cos(a*pi))
  if (crl && crl.enableFaceRim && crl.faceRimIntensity > 0) {
    out.set(
      [
        crl.faceRimLightColor[0] * crl.faceRimIntensity,
        crl.faceRimLightColor[1] * crl.faceRimIntensity,
        crl.faceRimLightColor[2] * crl.faceRimIntensity,
        -Math.cos(crl.faceRimAngle * Math.PI),
      ],
      88,
    );
  } else {
    out.fill(0, 88, 92);
  }
  // char_eye_params: (eyeBaseLight, eyeHighlight, eyeScatterLight, selfShadowRealisticMode).
  // Additive boost multipliers default to 0.0 in HGCharacterVolume & VFXPPCharacterDirectionalLight.
  if (activeCdl) {
    out.set(
      [
        activeCdl.eyeBaseLight,
        activeCdl.eyeHighlight,
        activeCdl.eyeScatterLight,
        activeCdl.selfShadowRealisticMode ? 1 : 0,
      ],
      92,
    );
  } else if (activeCv) {
    out.set(
      [
        activeCv.eyeBaseLight ?? 0,
        activeCv.eyeHighlight ?? 0,
        activeCv.eyeScatterLight ?? 0,
        0,
      ],
      92,
    );
  } else {
    out.set([0, 0, 0, 0], 92);
  }
  return out;
}

/** Collects active screenMaterials sorted by ascending priority (falls back to single screenMaterial). */
export function collectSortedScreenMaterials(
  screenEffects: SceneScreenEffects,
): SceneScreenMaterial[] {
  const raw =
    screenEffects.screenMaterials && screenEffects.screenMaterials.length > 0
      ? screenEffects.screenMaterials
      : screenEffects.screenMaterial
        ? [screenEffects.screenMaterial]
        : [];
  return raw
    .filter((sm) => sm.active)
    .slice()
    .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
}
