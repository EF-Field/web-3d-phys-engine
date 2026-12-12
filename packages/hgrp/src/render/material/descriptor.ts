import {
  AlphaMode,
  BaseMaterial,
  FaceCulling,
  FamilyMaterialBase,
  TransparentBlendMode,
} from '@renderer/material/types';
import {
  HGRP_SHADER_ALIASES,
  HGRP_SHADER_ID_BY_VARIANT,
  HGRPDroppedSubsystem,
  HGRPPermutation,
  hgrpPermutationShaderId,
  hgrpResolvePermutation,
  hgrpShaderVariantName,
} from './permutation';
import { unityCompareFunction } from '@renderer/webGPU/core/pipeline/types';
import type { UnitySamplerState } from '@renderer/webGPU/core/TextureManager';
import type { HGRPPreset, HGRPPresetMaterial } from '../../formats/preset';

// The HGRP (HypergryphRenderPipeline) material family reproduces the CharacterNPR shader
// variants from exported Unity material data. Parameter and texture-slot names mirror the HGRP
// property names verbatim so preset values load without translation.

export type HGRPShaderVariant =
  | 'CharacterNPR'
  | 'CharacterNPR_Skin'
  | 'CharacterNPR_Hair'
  | 'CharacterNPR_Eye'
  | 'CharacterNPR_VFX'
  | 'CharacterNPR_OverlayShadow'
  // HGRP/Effect/VFXBaseV2: the general effect shader of weapons, skills and scene effects
  | 'VFXBaseV2'
  // HGRP/Effect/VFXIce: unlit ice crystals (parallax-masked color, normal-mapped rim)
  | 'VFXIce'
  // HGRP/Effect/VFXRefract and VFXRadialBlur: the distortion shaders, which redraw the scene
  // color they sample (hgrpRenderPhase)
  | 'VFXRefract'
  | 'VFXRadialBlur'
  // HGRP/Effect/VFXDitherAlpha and HGRP/LitEffect: effect shaders whose color pass writes the
  // GBuffer, drawn here through the deferred Default Lit model (lighting/default_lit.wgsl)
  | 'VFXDitherAlpha'
  | 'LitEffect'
  // HGRP/Effect/VFXDitherAlphaNoLighting: VFXDitherAlpha's dithered cut under an unlit forward
  // color pass, on the same uniform block
  | 'VFXDitherAlphaNoLighting'
  // HGRP/Effect/VFXAdvance: the effect shader of the entity render VFX overlays drawn over a
  // character's own meshes
  | 'VFXAdvance'
  // HGRP/Effect/VFXCaptureMesh: the afterimage ghosts (EntityVFXAfterImageController) — the
  // VFXAdvance shading core under its own property set
  | 'VFXCaptureMesh'
  // HGRP/Effect/VFXWater: a premultiplied transparent surface lit by its own forward model
  | 'VFXWater'
  // HGRP/Effect/VFXWaterRefract: refractive water surface sharing HGRPVfxWaterParams in distortion
  | 'VFXWaterRefract'
  // HGRP/Effect/VFXCharacterOutline and VFXCharacterGrowing: unlit entity render VFX overlays
  // on a character's meshes — a tinted inverted hull, and a lit band at a moving cut-off plane
  | 'VFXCharacterOutline'
  | 'VFXCharacterGrowing'
  // HGRP/Effect/VFXDecal: a box projector that colors the opaque scene inside it, from the scene
  // depth (ground cracks and marks)
  | 'VFXDecal'
  // HGRP/FogSimple: unlit fog cards, a radial mask under a noise, faded by distance, height and
  // the scene depth behind them
  | 'FogSimple'
  // HGRP/Effect/VFXFakeVolumeFog: a box of fog, thick by the length of the view ray inside it
  | 'VFXFakeVolumeFog'
  // HGRP/Effect/VFXSmoke_SixWay: smoke lit through six baked light directions
  | 'VFXSmoke_SixWay'
  // HGRP/Foliage/Leaf: alpha-tested two-sided leaves (the scene foliage, and the flowers some
  // effects hold), drawn through the deferred "Two sided foliage" model
  | 'Leaf';

// The shader id vocabulary (base id per variant, permutation suffix) lives in permutation.ts.

// Per-character switches that decide whether an optional material layer is drawn at all.
// They belong to the character, not the scene: two characters in one frame can differ.
export interface HGRPCharacterFlags {
  // A character's max-potential effect (Laevatian's glow ring) is shown only once
  // that potential is unlocked, so those materials load disabled unless this is set.
  maxPotential?: boolean;
}

// Which flag, if any, gates a material. The export carries no per-renderer state, and the
// effect shader (CharacterNPR_VFX) is also what a character's permanent energy parts use —
// jsspsi's wings and tail fin — so the variant cannot be the gate; the max-potential materials
// are the ones the asset set names `toppotential`. Single source for both the load-time decision
// and the calibration UI's toggle (HGRPMaterialDescriptor.gate).
export function hgrpOptionalLayerFlag(materialName: string): keyof HGRPCharacterFlags | undefined {
  return /toppotential/i.test(materialName) ? 'maxPotential' : undefined;
}

// Shaders whose materials load but are never drawn, each with why nothing is shown
// for them. Any other unknown shader falls back to CharacterNPR, which draws an untextured
// surface — for these that is a white shape over the character.
export const HGRP_TRANSPARENT_DEPTH_ONLY_SHADER = 'HGRP/Effect/VFXTransparentDepthOnly';
export const HGRP_TRANSPARENT_DEPTH_ONLY_SHADER_ID = 'hgrp_vfx_transparent_depth_only_shader';

const HGRP_UNDRAWN_SHADERS: Readonly<Record<string, string>> = {
  // The pipeline's own default material, which the export reports on the effect-overlay copies
  // of a character's meshes (jsspsi's `vfxpart_*`: the horns, wings and fin duplicated for a
  // runtime effect) — their real material is assigned at run time, from data the export
  // does not carry. Drawn as anything they would be a white film over the authored meshes.
  'HGRP/Lit':
    'the pipeline default material — an effect part whose material the authoring pipeline assigns at run time',
};

// The property a variant's pass reads its ZWrite state from (VFXIce: `ZWrite [_VFXIceZWrite]`).
const HGRP_DEPTH_WRITE_PROPERTY: Partial<Record<HGRPShaderVariant, string>> = {
  VFXIce: '_VFXIceZWrite',
};

export function hgrpDepthWriteProperty(variant: HGRPShaderVariant): string {
  return HGRP_DEPTH_WRITE_PROPERTY[variant] ?? '_ZWrite';
}

// Pass state a variant's shader fixes rather than reading from a property. VFXDecal draws its
// box's back faces where they lie behind the opaque scene (`Cull Front`, `ZTest Greater`), so a
// decal shades every scene pixel inside its box, the camera inside it included.
// VFXFakeVolumeFog draws its box's back faces too, blending premultiplied (`Blend One
// OneMinusSrcAlpha`) whatever _SrcBlend / _DstBlend hold.
interface HGRPFixedPassState {
  cullMode: FaceCulling;
  depthCompare?: GPUCompareFunction;
  blendMode?: HGRPBlendMode;
}

const HGRP_FIXED_PASS_STATE: Partial<Record<HGRPShaderVariant, HGRPFixedPassState>> = {
  VFXDecal: { cullMode: 'front', depthCompare: 'greater' },
  VFXFakeVolumeFog: { cullMode: 'front', blendMode: 'premultiplied' },
};

// The depth test a variant's shader fixes, undefined where the material's state decides.
export function hgrpFixedDepthCompare(variant: HGRPShaderVariant): GPUCompareFunction | undefined {
  return HGRP_FIXED_PASS_STATE[variant]?.depthCompare;
}

// The variants whose authored shader has a SHADOWCASTER pass: the character shaders. No effect
// shader has one (vfxbasev2, vfxice, the distortion shaders: ForwardOnly / Distortion only),
// so an opaque effect mesh casts nothing however it is drawn.
const HGRP_SHADOW_CASTER_VARIANTS: ReadonlySet<HGRPShaderVariant> = new Set<HGRPShaderVariant>([
  'CharacterNPR',
  'CharacterNPR_Skin',
  'CharacterNPR_Hair',
  'CharacterNPR_Eye',
]);

export function hgrpVariantCastsShadow(variant: HGRPShaderVariant): boolean {
  return HGRP_SHADOW_CASTER_VARIANTS.has(variant);
}

// Where in the frame a material draws, after the reference pass structure
// (the transparent pass, then the distortion pass).
// 'distortion': a shader whose only pass is LightMode "Distortion" — it draws after the whole
// transparent queue, over the scene color it samples, and that sampled copy is taken once
// before the first distortion draw, so distortion draws never see
// each other. 'afterDistortion': a transparent material that sets
// _RenderTransparentAfterDistortion, drawn in the pass's transparentAfterDistortion list, over
// the distorted image and out of its reach. 'late': a transparent material that sets
// _RenderTransparentAfterDOF, queued after depth of field; with no depth-of-field pass here, it
// keeps its place as the last transparent queue, after the distortion pass. 'main': every
// other material, in the forward walk.
export type HGRPRenderPhase = 'main' | 'distortion' | 'afterDistortion' | 'late';

const HGRP_DISTORTION_VARIANTS: ReadonlySet<string> = new Set([
  'VFXRefract',
  'VFXRadialBlur',
  'VFXWaterRefract',
]);

export function isAfterDistortionRenderQueue(renderQueue: number | undefined): boolean {
  if (renderQueue === undefined) {
    return false;
  }
  return (
    (renderQueue >= 3460 && renderQueue <= 3640) || (renderQueue >= 3660 && renderQueue <= 3740)
  );
}

export function hgrpRenderPhase(material: HGRPMaterialDescriptor): HGRPRenderPhase {
  if (HGRP_DISTORTION_VARIANTS.has(material.variant)) {
    return 'distortion';
  }
  if (material.alphaMode !== 'blend') return 'main';
  if (material.floats._RenderTransparentAfterDOF === 1) return 'late';
  return material.floats._RenderTransparentAfterDistortion === 1 ||
    isAfterDistortionRenderQueue(material.renderQueue)
    ? 'afterDistortion'
    : 'main';
}

// Why nothing is shown for a shader's materials, when it is one of those.
export function hgrpUndrawnReason(shader: string): string | undefined {
  return HGRP_UNDRAWN_SHADERS[shader];
}

// The family variant implementing a preset's shader (`HGRP/Effect/VFXBaseV2` -> VFXBaseV2,
// an alias to its variant), undefined for a shader the family does not implement.
export function hgrpVariantForShader(shader: string): HGRPShaderVariant | undefined {
  if (shader === HGRP_TRANSPARENT_DEPTH_ONLY_SHADER) {
    // Depth-only pass carries no variant shading/textures; reuse the 0-texture VFXFakeVolumeFog
    // group-2 layout while createHGRPMaterialFromPreset marks colorWrite = false and assigns
    // HGRP_TRANSPARENT_DEPTH_ONLY_SHADER_ID.
    return 'VFXFakeVolumeFog';
  }
  const name = hgrpShaderVariantName(shader);
  return name in HGRP_SHADER_ID_BY_VARIANT ? (name as HGRPShaderVariant) : undefined;
}

// Unity BlendMode enum values that survive in the preset: 1 = One, 5 = SrcAlpha,
// 10 = OneMinusSrcAlpha. One / One adds (VFXCharacterOutline). The engine's generic 'blend' alphaMode means straight alpha
// (SrcAlpha/OneMinusSrcAlpha); the effect shaders ask for One/OneMinusSrcAlpha, i.e.
// premultiplied, which darkens by an extra factor of alpha if rendered as straight. The
// overlay-shadow shells (Blend Zero SrcColor) multiply: their shader's own blend, set by variant.
export type HGRPBlendMode = TransparentBlendMode;

const UNITY_BLEND_ZERO = 0;
const UNITY_BLEND_ONE = 1;
const UNITY_BLEND_DST_COLOR = 2;
const UNITY_BLEND_SRC_ALPHA = 5;
const UNITY_BLEND_ONE_MINUS_SRC_ALPHA = 10;

// VFXBaseV2's multiply mode (_BlendMode 2) sets DstColor / Zero: dst × src, the same product
// as the shells' Zero / SrcColor. SrcAlpha / One (5 / 1) scales additive emission by alpha in
// the blend unit instead of premultiplying in the shader.
export function hgrpBlendMode(floats: Record<string, number>): HGRPBlendMode {
  if (
    floats._SrcBlend === UNITY_BLEND_ONE &&
    floats._DstBlend === UNITY_BLEND_ONE_MINUS_SRC_ALPHA
  ) {
    return 'premultiplied';
  }
  if (floats._SrcBlend === UNITY_BLEND_DST_COLOR && floats._DstBlend === UNITY_BLEND_ZERO) {
    return 'multiply';
  }
  if (floats._SrcBlend === UNITY_BLEND_ONE && floats._DstBlend === UNITY_BLEND_ONE) {
    return 'additive';
  }
  if (floats._SrcBlend === UNITY_BLEND_SRC_ALPHA && floats._DstBlend === UNITY_BLEND_ONE) {
    return 'additiveAlpha';
  }
  return 'straight';
}

// Unity's CullMode values. The character shaders keep the state in _Cull, the effect shaders
// (CharacterNPR_VFX included) in _CullMode — whose inspector enum labels 1 "Back" and 2
// "Front", but the value reaches the pass's `Cull` state unchanged, so 2 culls back faces like everywhere else. Unset is Back.
const UNITY_CULL_MODES: readonly FaceCulling[] = ['none', 'front', 'back'];

export function unityFaceCulling(value: number | undefined): FaceCulling {
  return (value !== undefined && UNITY_CULL_MODES[value]) || 'back';
}

const HGRP_CULL_MODE_VARIANTS: ReadonlySet<HGRPShaderVariant> = new Set<HGRPShaderVariant>([
  'CharacterNPR_VFX',
  'VFXBaseV2',
  'VFXAdvance',
  'VFXCaptureMesh',
  'VFXIce',
  'VFXRefract',
  'VFXRadialBlur',
  'VFXDitherAlpha',
  'VFXDitherAlphaNoLighting',
  'LitEffect',
  'VFXWater',
  'VFXWaterRefract',
  'VFXCharacterOutline',
  'VFXCharacterGrowing',
  'FogSimple',
  'VFXSmoke_SixWay',
  'Leaf',
]);

export function hgrpFaceCulling(
  variant: HGRPShaderVariant,
  floats: Record<string, number>,
): FaceCulling {
  const fixed = HGRP_FIXED_PASS_STATE[variant]?.cullMode;
  if (fixed) {
    return fixed;
  }
  return unityFaceCulling(HGRP_CULL_MODE_VARIANTS.has(variant) ? floats._CullMode : floats._Cull);
}

// Variants whose Alpha (_BlendMode 0) leaves straight SrcAlpha / OneMinusSrcAlpha rather than
// outputting premultiplied color (One / OneMinusSrcAlpha).
const HGRP_STRAIGHT_ALPHA_BLEND_VARIANTS: ReadonlySet<HGRPShaderVariant> = new Set([
  'CharacterNPR',
  'CharacterNPR_Skin',
  'CharacterNPR_Hair',
  'CharacterNPR_Eye',
  'LitEffect',
  'Leaf',
]);

// Pass-state floats read outside the uniform structs (render state + phase gates), shared between
// descriptor creation and entity VFX runtime overrides.
export const HGRP_PASS_STATE_FLOAT_KEYS: readonly string[] = [
  '_SurfaceType',
  '_AlphaClip',
  '_EnableAlphaTest',
  '_AlphaClipThreshold',
  '_BlendMode',
  '_SrcBlend',
  '_DstBlend',
  '_CullMode',
  '_Cull',
  '_ZWrite',
  '_VFXIceZWrite',
  '_ZTest',
  '_RenderTransparentAfterDistortion',
];

export interface HGRPPassState {
  alphaMode: AlphaMode;
  alphaCutoff: number;
  cullMode: FaceCulling;
  blendMode: HGRPBlendMode;
  depthWrite: boolean;
  depthCompare: GPUCompareFunction;
}

// Map an animated _BlendMode override onto Unity's _SrcBlend / _DstBlend pair when the override
// updates _BlendMode directly without providing explicit blend factors.
export function hgrpApplyBlendModePreset(
  variant: HGRPShaderVariant,
  floats: Record<string, number>,
): void {
  const mode = floats._BlendMode;
  if (mode === 1) {
    floats._SrcBlend = UNITY_BLEND_ONE;
    floats._DstBlend = UNITY_BLEND_ONE;
  } else if (mode === 2) {
    floats._SrcBlend = UNITY_BLEND_DST_COLOR;
    floats._DstBlend = UNITY_BLEND_ZERO;
  } else if (mode === 4) {
    floats._SrcBlend = UNITY_BLEND_ONE;
    floats._DstBlend = UNITY_BLEND_ONE_MINUS_SRC_ALPHA;
  } else if (mode === 0) {
    floats._SrcBlend = HGRP_STRAIGHT_ALPHA_BLEND_VARIANTS.has(variant)
      ? UNITY_BLEND_SRC_ALPHA
      : UNITY_BLEND_ONE;
    floats._DstBlend = UNITY_BLEND_ONE_MINUS_SRC_ALPHA;
  }
}

export function hgrpAlphaMode(
  variant: HGRPShaderVariant,
  floats: Record<string, number>,
  isDepthOnly = false,
): AlphaMode {
  if (
    isDepthOnly ||
    variant === 'CharacterNPR_OverlayShadow' ||
    variant === 'VFXDecal' ||
    variant === 'VFXWaterRefract' ||
    variant === 'FogSimple' ||
    variant === 'VFXFakeVolumeFog'
  ) {
    return 'blend';
  }
  if (floats._SurfaceType === 1) {
    return 'blend';
  }
  if (floats._AlphaClip === 1 || floats._EnableAlphaTest === 1) {
    return 'mask';
  }
  return 'opaque';
}

export function hgrpMaterialBlendMode(
  variant: HGRPShaderVariant,
  floats: Record<string, number>,
): HGRPBlendMode {
  if (variant === 'CharacterNPR_OverlayShadow') {
    return 'multiply';
  }
  return HGRP_FIXED_PASS_STATE[variant]?.blendMode ?? hgrpBlendMode(floats);
}

export function hgrpPassState(
  variant: HGRPShaderVariant,
  floats: Record<string, number>,
  options: { isDepthOnly?: boolean; furPrepassed?: boolean } = {},
): HGRPPassState {
  const isDepthOnly = options.isDepthOnly ?? false;
  const furPrepassed = options.furPrepassed ?? false;
  if (isDepthOnly) {
    return {
      alphaMode: 'blend',
      alphaCutoff: floats._AlphaClipThreshold ?? 0.5,
      cullMode: unityFaceCulling(floats._CullMode),
      blendMode: hgrpMaterialBlendMode(variant, floats),
      depthWrite: true,
      depthCompare: 'less-equal',
    };
  }
  const alphaMode = hgrpAlphaMode(variant, floats, false);
  const blend = alphaMode === 'blend';
  return {
    alphaMode,
    alphaCutoff: floats._AlphaClipThreshold ?? 0.5,
    cullMode: hgrpFaceCulling(variant, floats),
    blendMode: hgrpMaterialBlendMode(variant, floats),
    depthWrite: blend ? floats[hgrpDepthWriteProperty(variant)] === 1 : !furPrepassed,
    depthCompare:
      hgrpFixedDepthCompare(variant) ??
      (blend ? unityCompareFunction(floats._ZTest) : furPrepassed ? 'equal' : 'less'),
  };
}

// The stencil choreography (hgrp-shading-model §5), moved from a
// depth prepass into the forward pass's opaque walk, which DrawListBuilder orders the same way.
// 'stamp': every opaque material's main draw writes its group, always, replacing — the eye
// materials _PreZStencilRefOption (52, "Draw Over Hair", carries bit 16; 36 is off), cloth,
// skin and the hair body 36 — so a surface in front of a brow takes its pixels back.
// 'hairYield': the hair strands inside the brow cut-out (_HairBrowMask, drawn by
// HGRPHairUnderBrowStage after the opaque walk with _HairStencilRef: 36 = "On", 52 turns the
// yield off) draw only where bit 16 is clear, so the brow shows through the bangs but never
// through the face, and never through hair the mask leaves white. 'gate': the overlay-shadow
// shells read the result — _ShadowOverIris 20 draws only over eye pixels (bits 16 + 4), 4 only
// over the rest of the character. 'decal': a VFXDecal that reads the character bit
// (_StencilReadMask 32, Comp Equal against _StencilRef 0) draws only off the characters.
// 'vfxClear': visible VFX draws clear the character bloom stencil bits on depth pass so VFX
// overlapping a character receive full Scene Bloom instead of Character Bloom.
// 'none': the pass default (character blend materials like glass, depth-only passes, a decal that
// reads no stencil bit).
export type HGRPStencilRole = 'none' | 'stamp' | 'hairYield' | 'gate' | 'decal' | 'vfxClear';

export const HGRP_STENCIL_EYE_BIT = 16;
export const HGRP_STENCIL_GATE_MASK = 20;
// The bit every character stamp carries (36 = 32 + 4, 52 = 32 + 16 + 4), the one the decals read
export const HGRP_STENCIL_CHARACTER_BIT = 32;
const HGRP_STENCIL_BODY_REF = 36;
const HGRP_STENCIL_SHELL_OVER_BODY = 4;

const HGRP_VFX_CLEAR_VARIANTS: ReadonlySet<HGRPShaderVariant> = new Set<HGRPShaderVariant>([
  'CharacterNPR_VFX',
  'VFXBaseV2',
  'VFXIce',
  'VFXRefract',
  'VFXRadialBlur',
  'VFXDitherAlpha',
  'VFXDitherAlphaNoLighting',
  'LitEffect',
  'VFXAdvance',
  'VFXCaptureMesh',
  'VFXWater',
  'VFXWaterRefract',
  'VFXCharacterOutline',
  'VFXCharacterGrowing',
  'FogSimple',
  'VFXFakeVolumeFog',
  'VFXSmoke_SixWay',
]);

// Role of a material's main draw (the under-brow strands are a second draw, see
// hgrpHairYieldRef).
export function hgrpStencilRole(material: HGRPMaterialDescriptor): HGRPStencilRole {
  if (material.variant === 'CharacterNPR_OverlayShadow') {
    return 'gate';
  }
  if (material.variant === 'VFXDecal') {
    return hgrpDecalReadsStencil(material.floats) ? 'decal' : 'none';
  }
  if (material.colorWrite === false) {
    return 'none';
  }
  if (HGRP_VFX_CLEAR_VARIANTS.has(material.variant)) {
    return 'vfxClear';
  }
  return material.alphaMode === 'blend' ? 'none' : 'stamp';
}

// The stencil reference a material's main draw runs with, for its role above.
export function hgrpStencilRef(material: HGRPMaterialDescriptor): number {
  switch (hgrpStencilRole(material)) {
    case 'gate':
      return material.floats._ShadowOverIris ?? HGRP_STENCIL_SHELL_OVER_BODY;
    case 'stamp':
      return material.floats._PreZStencilRefOption ?? HGRP_STENCIL_BODY_REF;
    case 'decal':
      return material.floats._StencilRef ?? 0;
    case 'vfxClear':
      return 0;
    default:
      return 0;
  }
}

// The exported decals read either the character bit or nothing (_StencilReadMask 32 or 0); a
// mask is pipeline state, so any other one would need a role of its own.
function hgrpDecalReadsStencil(floats: Record<string, number>): boolean {
  const mask = floats._StencilReadMask ?? 0;
  if (mask !== 0 && mask !== HGRP_STENCIL_CHARACTER_BIT) {
    throw new Error(`HGRP VFXDecal: _StencilReadMask ${mask} has no stencil role`);
  }
  return mask !== 0;
}

// The reference of the hair's under-brow draw ('hairYield'): with bit 16 clear (36) the test
// passes only where no eye stamp is; with 52 it always passes and the yield is off.
export function hgrpHairYieldRef(material: HGRPMaterialDescriptor): number {
  return material.floats._HairStencilRef ?? HGRP_STENCIL_BODY_REF;
}

// Which eye-region surface a CharacterNPR_Eye material is. The two share one shader in the asset
// set and the export carries no explicit tag; the engine needs the distinction because the iris
// card sits behind the eye-white and is drawn through it (HGRPEyeOverlayStage) and shades unlit,
// while the brow is a regular opaque surface that shows through the bangs.
export type HGRPEyeLayer = 'iris' | 'brow';

// Derivation rule: the catchlight (_EyeHighLight) is the only Eye-variant feature that is
// definitionally an eyeball feature — a brow can legitimately carry a matcap, a shadow LUT or
// a ramp, so none of those is an identity. No render-state key separates the two either: both
// sit in the _PreZStencilRefOption 52 show-through group (_AlphaDstBlend differs, 0 vs 10, but
// the export does not carry its semantics). Holds for both exported characters (2026-09-02).
export function hgrpEyeLayer(
  variant: HGRPShaderVariant,
  floats: Record<string, number>,
): HGRPEyeLayer | undefined {
  if (variant !== 'CharacterNPR_Eye') {
    return undefined;
  }
  return floats._EyeHighLight === 1 ? 'iris' : 'brow';
}

declare module '@renderer/material/types' {
  interface FamilyMaterialDescriptors {
    hgrp: HGRPMaterialDescriptor;
  }
}

export interface HGRPMaterialDescriptor extends FamilyMaterialBase {
  materialType: 'hgrp';
  materialKey: string; // hgrp_<character>_<materialName>
  materialName: string; // glb material name == preset key (the join key)
  variant: HGRPShaderVariant;
  textures: Record<string, string>; // HGRP slot name -> registered texture assetId
  samplers: Record<string, UnitySamplerState>; // HGRP slot name -> its texture's sampler state
  // HGRP slot name -> whether its texture is sRGB-imported, where the export says; a slot it is
  // silent on takes the slot table's role (hgrpSlotSrgb)
  textureSrgb: Record<string, boolean>;
  floats: Record<string, number>; // HGRP float params, names verbatim
  colors: Record<string, [number, number, number, number]>;
  alphaMode: AlphaMode;
  alphaCutoff: number;
  cullMode: FaceCulling;
  blendMode: HGRPBlendMode;
  depthWrite?: boolean;
  depthCompare?: GPUCompareFunction;
  renderQueue?: number;
  // False for depth-only shaders such as HGRP/Effect/VFXTransparentDepthOnly (writeMask = 0).
  colorWrite?: boolean;
  // Resolved once at load (hgrpEyeLayer); the draw lists and the shader read this role, never
  // a feature flag or a texture's presence, to tell the iris from the brow.
  eyeLayer?: HGRPEyeLayer;
  // The static subsystems this material enables (permutation.ts). customShaderId is its
  // serialization; both are written together by hgrpRefreshPermutation (and, for a material
  // under an entity VFX, hgrpApplyMaterialOverride) and nowhere else, so
  // the draw lists, the binder and the pipeline key never disagree about what is on.
  permutation: HGRPPermutation;
  // Shader keywords switched on beside the preset's gates: the ones the material compiles in
  // (preset `keywords`; some have no material property behind them, as the material editor sets
  // them from an enum such as _HoudiniVATType), and the ones an entity effect's material
  // override enables (VFX_CHARACTER_DISSOLVE).
  keywords?: readonly string[];
  // False keeps the material out of the draw lists entirely (see HGRPCharacterFlags). The
  // draw list reads this boolean and nothing else — it must never test a character or
  // material name to decide what to draw.
  enabled: boolean;
  // The character flag that switches this material, resolved at load (hgrpOptionalLayerFlag);
  // undefined for a material that is always drawn.
  gate?: keyof HGRPCharacterFlags;
  // Skin-joint index (palette order) whose posed frame is this material's object space, or
  // undefined for the model's own frame. The face shader reads the light and the camera in object
  // space (SDF mirror and yaw, highlight offset; hgrp-shading-model §2), and in the authored setup
  // that space is the face renderer's root bone — Unity's unity_ObjectToWorld of a skinned mesh is
  // its root bone's matrix — so the SDF turns with the head. Resolved at load by
  // hgrpResolveObjectFrame; the shader composes the model matrix with that joint's palette entry
  // (lighting/hgrp_npr.wgsl hgrp_object_to_world).
  objectFrameJoint?: number;
}

// Give a material the object frame its shading expects: the SDF face shadow wants the head, and so
// do hair — its strands run along the object-space up and its lobes fade with the object-space view
// direction (hgrp-shading-model §3) — and the eye, whose ramp reads the light flattened to the
// object's horizontal plane (§4); hair and eye meshes hang under the head bone. `jointNames` is the
// skin's joint list in palette order, `headJoint` the preset's. A skin without the head leaves the
// model frame in place — and says so, since a body-frame SDF shows a seam wherever the head turns.
export function hgrpResolveObjectFrame(
  material: HGRPMaterialDescriptor,
  jointNames: readonly string[],
  headJoint: string | undefined,
): void {
  const wantsHead =
    material.permutation.enabled.includes('sdf') ||
    material.variant === 'CharacterNPR_Hair' ||
    material.variant === 'CharacterNPR_Eye';
  if (!wantsHead) {
    return;
  }
  const joint = headJoint === undefined ? -1 : jointNames.indexOf(headJoint);
  if (joint < 0) {
    console.warn(
      `[hgrp] ${material.materialName}: skin has no head joint (${headJoint ?? 'none in the preset'}), ` +
        'the SDF face shadow stays in the model frame',
    );
    return;
  }
  material.objectFrameJoint = joint;
}

/**
 * A preset's texture file (by filename, as preset.json names it) to the texture asset it is
 * registered as — the URL the file is served from, so every material referencing one file binds
 * one texture, whoever owns the material; undefined when the file is not published.
 */
export type HGRPTextureResolver = (filename: string) => string | undefined;

export function hgrpMaterialKey(character: string, materialName: string): string {
  return `hgrp_${character}_${materialName}`;
}

// A gate on without its texture leaves the subsystem off (permutation.ts); said out loud, since
// the alternative — shading with a placeholder texture — looks like a correct render.
function warnDroppedSubsystems(materialName: string, dropped: HGRPDroppedSubsystem[]): void {
  if (dropped.length === 0) {
    return;
  }
  const detail = dropped
    .map((entry) => `${entry.subsystem} (${entry.gate} on, no ${entry.missing.join('/')})`)
    .join(', ');
  console.warn(`[hgrp] ${materialName}: gates on without their textures, left off: ${detail}`);
}

// Re-resolve the permutation from the descriptor's current floats and textures. The load-time
// factories call it once; the calibration GUI calls it after flipping a static gate, which
// then resolves to another permutation — a new shader module and pipeline on first draw.
export function hgrpRefreshPermutation(material: HGRPMaterialDescriptor): void {
  const { permutation, dropped } = hgrpResolvePermutation(
    material.variant,
    material.floats,
    material.textures,
    material.keywords,
  );
  material.permutation = permutation;
  material.customShaderId = hgrpPermutationShaderId(permutation);
  warnDroppedSubsystems(material.materialName, dropped);
}

export function createHGRPMaterialFromPreset(
  character: string,
  materialName: string,
  preset: HGRPPresetMaterial,
  textureId: HGRPTextureResolver,
  flags: HGRPCharacterFlags = {},
): HGRPMaterialDescriptor {
  const floats = preset.floats;

  // A file that is not published leaves its slot empty, which switches its subsystem off
  const textures: Record<string, string> = {};
  const samplers: Record<string, UnitySamplerState> = {};
  const textureSrgb: Record<string, boolean> = {};
  for (const [slot, filename] of Object.entries(preset.textures)) {
    const id = textureId(filename);
    if (id === undefined) continue;
    textures[slot] = id;
    const sampler = preset.samplers?.[slot];
    if (sampler) {
      const { wrapU, wrapV, filterMode, aniso, colorSpace } = sampler;
      samplers[slot] = { wrapU, wrapV, filterMode, aniso };
      if (colorSpace) textureSrgb[slot] = colorSpace === 'sRGB';
    }
  }

  const colors: Record<string, [number, number, number, number]> = {};
  for (const [name, rgba] of Object.entries(preset.colors)) {
    colors[name] = [rgba[0] ?? 1, rgba[1] ?? 1, rgba[2] ?? 1, rgba[3] ?? 1];
  }

  // An unimplemented HGRP variant (Laevatian carries HGRP/CharacterNPR_VFX) still renders,
  // through the generic CharacterNPR model — with the wrong shading and none of its own
  // parameter vocabulary. Silence would make that indistinguishable from a correct render,
  // which is the same failure mode as a missing texture quietly resolving to white.
  const knownVariant = hgrpVariantForShader(preset.shader);
  const undrawnReason = hgrpUndrawnReason(preset.shader);
  if (undrawnReason !== undefined) {
    console.log(`[hgrp] ${materialName}: ${preset.shader} is ${undrawnReason}; not drawn`);
  } else if (!knownVariant) {
    console.warn(
      `[hgrp] ${materialName}: shader "${preset.shader}" has no variant implementation, ` +
        'falling back to CharacterNPR — shading will be wrong for this material',
    );
  }
  const unimplemented =
    HGRP_SHADER_ALIASES[preset.shader.split('/').pop() ?? '']?.unimplementedKeywords.filter((k) =>
      preset.keywords?.includes(k),
    ) ?? [];
  if (unimplemented.length) {
    console.warn(
      `[hgrp] ${materialName}: ${preset.shader} drawn as ${knownVariant} without ` +
        unimplemented.join(', '),
    );
  }
  const variant: HGRPShaderVariant = knownVariant ?? 'CharacterNPR';
  const gateFlag = hgrpOptionalLayerFlag(materialName);

  // Unity material semantics: _SurfaceType 1 = transparent, _Cull 0 = two-sided (2 =
  // back-face culling). Cutout has TWO gates in HGRP: _AlphaClip and _EnableAlphaTest
  // (Pelica's cloth_01 uses only the latter — audited 2026-09-01, all-materials _AlphaClip
  // is 0). The glb's own alphaMode/doubleSided are export artifacts of the FBX->glTF
  // conversion — the preset is authoritative. The overlay-shadow shells are the exception:
  // their shader fixes Blend Zero SrcColor and the transparent queue itself, so a shell
  // material carries neither _SurfaceType nor blend factors. So is VFXDecal: its one pass
  // blends with _SrcBlend / _DstBlend whatever _SurfaceType says (which only feeds its
  // responsive-transparency output), and every exported decal sits in the transparent queue.
  // FogSimple and VFXFakeVolumeFog have no _SurfaceType: their one forward pass always blends
  // (ZWrite Off).
  const isDepthOnly = preset.shader === HGRP_TRANSPARENT_DEPTH_ONLY_SHADER;
  const mergedFloats = { ...floats, ...preset.ints };
  const passState = hgrpPassState(variant, mergedFloats, { isDepthOnly });

  const material: HGRPMaterialDescriptor = {
    materialType: 'hgrp',
    customShaderId: isDepthOnly
      ? HGRP_TRANSPARENT_DEPTH_ONLY_SHADER_ID
      : HGRP_SHADER_ID_BY_VARIANT[variant],
    materialKey: hgrpMaterialKey(character, materialName),
    materialName,
    variant,
    textures,
    samplers,
    textureSrgb,
    floats: mergedFloats,
    colors,
    alphaMode: passState.alphaMode,
    alphaCutoff: passState.alphaCutoff,
    cullMode: passState.cullMode,
    blendMode: passState.blendMode,
    depthWrite: passState.depthWrite,
    depthCompare: passState.depthCompare,
    ...(preset.renderQueue !== undefined ? { renderQueue: preset.renderQueue } : {}),
    ...(isDepthOnly ? { colorWrite: false } : {}),
    eyeLayer: hgrpEyeLayer(variant, floats),
    permutation: { variant, enabled: [] },
    keywords: preset.keywords,
    enabled: undrawnReason === undefined && (gateFlag === undefined || flags[gateFlag] === true),
    gate: gateFlag,
  };
  if (!isDepthOnly) {
    hgrpRefreshPermutation(material);
  }
  return material;
}

// A glb material with no preset entry gets a translucent dark CharacterNPR fill, so the gap shows
// instead of rendering as an opaque grey slab.
export function createDefaultHGRPMaterial(
  character: string,
  materialName: string,
): HGRPMaterialDescriptor {
  const material: HGRPMaterialDescriptor = {
    materialType: 'hgrp',
    customShaderId: HGRP_SHADER_ID_BY_VARIANT.CharacterNPR,
    materialKey: hgrpMaterialKey(character, materialName),
    materialName,
    variant: 'CharacterNPR',
    textures: {},
    samplers: {},
    textureSrgb: {},
    // Explicit shadow params so the fill still shades instead of rendering unlit
    floats: { _ShadowColorBrightness: 0.5, _ShadowColorSaturation: 1 },
    colors: { _BaseColor: [0.12, 0.15, 0.25, 0.15] },
    alphaMode: 'blend',
    alphaCutoff: 0.5,
    cullMode: 'back',
    blendMode: 'straight',
    permutation: { variant: 'CharacterNPR', enabled: [] },
    enabled: true,
  };
  hgrpRefreshPermutation(material);
  return material;
}
