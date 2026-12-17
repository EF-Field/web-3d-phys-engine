import { hgrpVariantCastsShadow } from './descriptor';
import type { HGRPMaterialDescriptor, HGRPShaderVariant } from './descriptor';
import type { HGRPPermutation } from './permutation';
import type { UnitySamplerState } from '@renderer/webGPU/core/TextureManager';
import { hgrpSlotOwners } from './subsystems';

// Texture slots of the HGRP family and their group-2 binding numbers. The binding scheme,
// shared by the bind group layout (render/HGRPMaterialResources.ts), the bind group
// entries (MaterialBinder) and the generated WGSL declarations (wgsl.ts):
//
//   0             uniform block (HGRPMaterialParams or HGRPVfxParams, by variant)
//   1             base_sampler (linear/repeat)
//   2             ramp_sampler (linear/clamp — ramps and LUTs are lookup strips)
//   3 + i         the variant's i-th slot in HGRP_TEXTURE_SLOTS_BY_VARIANT
//   35 + i        that slot's own sampler (the effect variants only, see
//                 HGRP_TEXTURE_SAMPLED_VARIANTS)
//
// A permutation binds the subset of its variant's slots whose subsystem is enabled (an ungated
// slot is always bound); a slot keeps its binding number whether or not its neighbours are
// bound, so one variant's slot reads the same number in every capture. Samplers are shared
// across textures (two for the whole group): default WebGPU limits allow 16 sampled textures
// AND 16 samplers per stage. A variant lists the slots the authored shader of that variant reads
// (what the exported presets declare) — no more, and no less: a slot whose shading is not
// implemented here yet stays listed and appears in HGRP_UNIMPLEMENTED_SLOTS, so the gap is
// visible instead of being deleted. The shader catalog test enforces both directions.

// A texture's color space is the export's fact about the texture (its import setting, carried in
// the preset's samplers, hgrpSlotSrgb); the roles below are what a slot holds when the data is
// silent, and they agree with the export wherever both exist.
//
// Color slots are created as rgba8unorm-srgb so sampling decodes to linear; everything else
// (normals, masks) is data and stays raw. _ShadowLutTex is a color texture: the shading
// indexes it by the sRGB-ENCODED albedo (hgrp-shading-model §1.6), i.e. the LUT is
// authored in display space, and its output is display space too — read
// raw, the skin LUT turns a 0.03 albedo into a 0.20 shadow color, a shadow six times brighter
// than the lit surface, while decoded it gives 0.034, the albedo tinted warm (probe
// 2026-09-03-5).
//
// The two ramp strips (_DiffRampMap `_RD`, _SpecRampMap `_RS`) are the exception, and a measured
// one. _SpecRampMap is the tint the F0 is multiplied by; its metal row (v = 0, the strip's bottom)
// is a pale lavender (248/219/255 .. 211/237/255) that decoded becomes (0.94, 0.71, 1.0) and turns
// every metal highlight violet, where the reference renders' silver hardware reads neutral
// (Pelica's buckles, user 2026-12-02); raw it is the faint cool tint (0.97, 0.86, 1.0).
// _DiffRampMap: its rgb is not displayed, it is a HUE NUDGE — `col x lerp(1, rgb, chroma)`
// renormalized back to col's luma (§1.7), with `chroma = max(rgb) - min(rgb)` measuring the texel's
// own saturation. Decoding the strip to linear inflates both terms: at the body ramp's terminator
// (u 0.59, raw 236/156/121) chroma goes 0.45 -> 0.65 and the tint (0.97, 0.83, 0.76) -> (0.90,
// 0.57, 0.48), which halves green and blue and paints a saturated orange band along the terminator
// — a vertical stripe down a cylindrical upper arm, which the reference renders do not have (bare
// skin reads bright and untinted there, user 2026-09-11). Read raw, the same texel is the gentle
// warm shift the formula's shape implies. The alpha, the lit weight, is unaffected by the format
// either way.
//
// A slot's `unset` names the texture the authored shader's Properties block substitutes when a
// material leaves the slot empty (`= "white" {}` / `= "black" {}`), for the slots where that
// stand-in is part of the subsystem's formula rather than an absence: the character VFX layer's
// main map defaults to white (no pattern, coverage 1 — Laevatian's ember materials set only the
// blend map) and its blend map to black (no flow, dissolve threshold never reached). A slot
// without `unset` is required: a gate on without it leaves the subsystem off (permutation.ts).
// The ramps' white is the same kind of stand-in: a material that switches its ramp on without
// a strip (ardelia's sheep, yvonne's prop) samples white — no hue nudge, the lit weight 1, a
// fully lit surface — where leaving the subsystem off would draw the smoothstep terminator.
// `bump` is Unity's built-in "bump" texture, RGBA (0.5, 0.5, 1, 0.5), read as data.
export type HGRPUnsetTexture = 'white' | 'black' | 'bump';

export interface HGRPTextureSlot {
  srgb: boolean;
  unset?: HGRPUnsetTexture;
  // Point-sampled integer LUTs read with textureLoad rather than a sampler, keeping the group
  // within WebGPU's 16-sampler limit.
  noSampler?: boolean;
}

export const HGRP_TEXTURE_SLOTS: Readonly<Record<string, HGRPTextureSlot>> = {
  _BaseMap: { srgb: true },
  _DiffRampMap: { srgb: false, unset: 'white' },
  _BumpMap: { srgb: false },
  _ShadowLutTex: { srgb: true },
  _SDFLightmap: { srgb: false },
  _SDFMask: { srgb: false },
  _HighlightMap: { srgb: false },
  _EmotionMap: { srgb: true },
  _EmissionMap: { srgb: true },
  _EmissionTex: { srgb: true, unset: 'black' },
  // The coat's coverage in .r; the shader's Properties default is white (full coat)
  _ClearCoatMask: { srgb: false, unset: 'white' },
  // The silk lobe's scale (.r) and anisotropy (.g) in the advanced mode; white by default
  _SilkStockingsMask: { srgb: false, unset: 'white' },
  // The parallax glow's height (.r); the Properties default is white
  _ParallaxTex: { srgb: false, unset: 'white' },
  // The UV2 color's alpha (.a), root tint (.g) and depth tint (.b) masks on UV1; white by default
  _ExtraAlphaMask: { srgb: false, unset: 'white' },
  // The stylized fresnel's noise (.r, or .a with .rgb as color); the Properties default is white
  _StylizedFresnelNoiseMap: { srgb: false, unset: 'white' },
  // Per-strand shift of the hair bands in .r (0.5 = none); the Properties default is linearGrey,
  // which a missing map leaves the subsystem off to match
  _StrokeMap: { srgb: false },
  _SpecRampMap: { srgb: false, unset: 'white' },
  _MetallicGlossMap: { srgb: false },
  _SplitNormalMap: { srgb: false },
  // The strands that yield to the brow (.r below the threshold). Black, not the Properties default
  // (white), stands in: hair drawn under the brow without a mask yields everywhere, as its stencil
  // setting asks (hgrp-shading-model §5).
  _HairBrowMask: { srgb: false, unset: 'black' },
  _LineMap: { srgb: false },
  _MatcapTex: { srgb: true },
  _OutlineMask: { srgb: false },
  _MainTex: { srgb: true },
  // VFXDitherAlpha's second main map (color only); the Properties default is white
  _MainTex2: { srgb: true, unset: 'white' },
  _BlendTex: { srgb: true },
  // VFXRefract's colour strip (_USE_SATURATION), read along u by the scene colour's luma; the
  // Properties default is white
  _ColorRamp: { srgb: true, unset: 'white' },
  _DisturbTex1: { srgb: false },
  _MaskTex: { srgb: false },
  // The character VFX layer (_EnableCharacterVFX): a pattern whose R doubles as coverage and a
  // mask whose R is the dissolve threshold and the UV warp — data, not color.
  _VFXSpecialMainTex: { srgb: false, unset: 'white' },
  _VFXSpecialBlendTex: { srgb: false, unset: 'black' },
  // Fur. The direction map ("方向 RG / 疏密 B / 长短 A") ships as a _D texture, i.e. imported as a
  // color texture, and the fur is authored against that: its density B averages 0.65 raw but
  // 0.39 decoded, and only the decoded value makes the tip cutoff (0.394, sharpened to 0.63)
  // thin the shells toward the tip instead of leaving them half covered — read raw, the shells
  // stack into an opaque, bumpy solid. The direction xy is insensitive to the decode (it moves
  // the noise lookup by 0.005 uv per layer); the length in A is never decoded. The strand
  // noise is data; the dye is a color screened into the base color.
  // The Properties default is "bump": no direction offset, full density, half length — a fur
  // material without a direction map (purrche, aurora, deepfin) still grows strands.
  _FurDirMap: { srgb: true, unset: 'bump' },
  _FurMap: { srgb: false, unset: 'white' },
  _FurDyeMap: { srgb: true },
  // VFXBaseV2's sampled layers. Each holds whatever its role takes — a disturb normal map, a
  // weight or mask ramp, a blend color, a dissolve noise — and the export carries no texture
  // color space, so they are read as data, like the roles' own slots on the character
  // effect (_DisturbTex1, _MaskTex). The Properties default of every one is white, which is also
  // what the effect samples for a layer whose role texture the material leaves empty.
  _SampleTex0: { srgb: false, unset: 'white' },
  _SampleTex1: { srgb: false, unset: 'white' },
  _SampleTex2: { srgb: false, unset: 'white' },
  _SampleTex3: { srgb: false, unset: 'white' },
  _SampleTex4: { srgb: false, unset: 'white' },
  _SampleTex5: { srgb: false, unset: 'white' },
  // The vertex push (.r) of VFXBaseV2, VFXWater and VFXDitherAlpha, and its mask (.r); white by
  // default
  _OffsetTex: { srgb: false, unset: 'white' },
  _OffsetMaskTex: { srgb: false, unset: 'white' },
  // FogSimple's noise (.r), which thins the fog and, with _UseWind, scrolls over it
  _NoiseTex: { srgb: false, unset: 'white' },
  // VFXSmoke_SixWay's baked lighting: rgb the light reaching the texel from +x, +y, +z (positive)
  // or −x, −y, −z (negative) of the tangent frame, positive a the opacity
  _PositiveAxesLightmap: { srgb: false, unset: 'white' },
  _NegativeAxesLightmap: { srgb: false, unset: 'white' },
  // The Houdini VAT of VFXBaseV2, VFXIce and LitEffect: one row of point positions per frame,
  // plus integer-indexed rotation quaternions and fluid lookup coordinates read via textureLoad.
  _PositionTexture: { srgb: false, unset: 'white' },
  _RotationTexture: { srgb: false, unset: 'white', noSampler: true },
  _LookupTable: { srgb: false, unset: 'white', noSampler: true },
  // VFXIce: normal xy, roughness z (unread), emissive mask w; Properties default "bump"
  _NREMap: { srgb: false, unset: 'bump' },
  // The dissolve noise (.r) of VFXIce, VFXRefract, VFXAdvance and the character dissolve;
  // VFXRefract's offset map
  _DissolveTex: { srgb: false, unset: 'white' },
  _RefractTex: { srgb: false, unset: 'white' },
  // VFXDitherAlpha's and LitEffect's tangent normal map (AG-packed, as DXT5nm); Leaf's packs
  // the normal in rg, the roughness in b and the inverse transmission in a
  _NormalMap: { srgb: false, unset: 'bump' },
  _SequenceNormalMap: { srgb: false, unset: 'bump' },
  // LitEffect: albedo (a = parallax mask), metallic / roughness / occlusion (/ parallax mask),
  // the emissive channel weights, the parallax color lookup (.g) and its height field (.r,
  // Properties default "black": no preset assigns it)
  _BaseColorMap: { srgb: true },
  _MROMap: { srgb: false },
  // LitEffect's detail map: RG normal, B roughness or albedo-tint mask, A roughness or occlusion;
  // the Properties default is "bump"
  _DetailMap: { srgb: false, unset: 'bump' },
  _EmissiveMap: { srgb: true },
  _ParallaxMap: { srgb: false },
  _ParallaxNoiseMap: { srgb: false, unset: 'black' },
  // VFXDecal: the weight ramp (.r) scaling its disturb and dissolve, the parallax height field
  // (.r), the crack mask (.r) and the crack noise; each is data, white by default
  _WeightTex: { srgb: false, unset: 'white' },
  _DepthTex: { srgb: false, unset: 'white' },
  _CrackMask: { srgb: false, unset: 'white' },
  _CrackNoiseTex: { srgb: false, unset: 'white' },
};

// Slots each variant can bind, in binding order (3..): the texture slots the exported presets
// declare for materials of that variant. Append new slots at the end — the position is the
// binding number. _OutlineMask is excluded because the outline pass binds it in its own layout.
export const HGRP_TEXTURE_SLOTS_BY_VARIANT: Readonly<Record<HGRPShaderVariant, readonly string[]>> =
  {
    CharacterNPR: [
      '_BaseMap',
      '_DiffRampMap',
      '_BumpMap',
      '_SpecRampMap',
      '_MetallicGlossMap',
      '_EmissionMap',
      '_ShadowLutTex',
      '_ClearCoatMask',
      '_SilkStockingsMask',
      '_ParallaxTex',
      '_MatcapTex',
      '_ExtraAlphaMask',
      '_StylizedFresnelNoiseMap',
      '_VFXSpecialMainTex',
      '_VFXSpecialBlendTex',
      '_FurDirMap',
      '_FurMap',
      '_FurDyeMap',
      '_DissolveTex',
    ],
    CharacterNPR_Skin: [
      '_BaseMap',
      '_DiffRampMap',
      '_BumpMap',
      '_ShadowLutTex',
      '_SDFLightmap',
      '_SDFMask',
      '_HighlightMap',
      '_EmotionMap',
      '_EmissionMap',
      '_StylizedFresnelNoiseMap',
      '_VFXSpecialMainTex',
      '_VFXSpecialBlendTex',
      '_DissolveTex',
    ],
    // No _BumpMap: the hair shader's _NORMALMAP reads _SplitNormalMap.rg and never samples
    // _BumpMap, so the file a preset assigns to that key stays unbound.
    CharacterNPR_Hair: [
      '_BaseMap',
      '_DiffRampMap',
      '_SpecRampMap',
      '_MetallicGlossMap',
      '_BumpMap',
      '_SplitNormalMap',
      '_ShadowLutTex',
      '_EmissionMap',
      '_HairBrowMask',
      '_LineMap',
      '_StylizedFresnelNoiseMap',
      '_StrokeMap',
      '_VFXSpecialMainTex',
      '_VFXSpecialBlendTex',
      '_DissolveTex',
    ],
    CharacterNPR_Eye: [
      '_BaseMap',
      '_DiffRampMap',
      '_MatcapTex',
      '_ShadowLutTex',
      '_EmissionMap',
      '_DissolveTex',
    ],
    // Effect layers, each sampled on its own UV set with its own scroll, rotation and tiling:
    // _MainTex the base pattern (usually read as alpha only; absent on Laevatian's material ->
    // the white default leaves it a no-op), _BlendTex the emissive flow, _DisturbTex1 the noise
    // that warps the others, _MaskTex the alpha stencil. No _BaseMap/_DiffRampMap: the effect
    // shader has no base color and no ramp.
    CharacterNPR_VFX: [
      '_MainTex',
      '_BlendTex',
      '_DisturbTex1',
      '_MaskTex',
      '_DissolveTex',
      '_NormalMap',
      '_EmissionTex',
      '_OffsetTex',
      '_OffsetMaskTex',
    ],
    // The shadow shells: one mask, read as the multiply density (materials/HGRPOverlayShadow.wgsl)
    CharacterNPR_OverlayShadow: ['_BaseMap'],
    // The general effect shader binds no role texture by name: the material's _SAMPLE_TEXn
    // layers carry them (_DisturbTex1 and friends are only what its editor copied there).
    VFXBaseV2: [
      '_MainTex',
      '_SampleTex0',
      '_SampleTex1',
      '_SampleTex2',
      '_SampleTex3',
      '_SampleTex4',
      '_SampleTex5',
      '_OffsetTex',
      '_OffsetMaskTex',
      '_PositionTexture',
      '_RotationTexture',
      '_LookupTable',
    ],
    VFXIce: [
      '_MainTex',
      '_NREMap',
      '_ParallaxTex',
      '_DissolveTex',
      '_PositionTexture',
      '_RotationTexture',
    ],
    VFXRefract: ['_RefractTex', '_MaskTex', '_BlendTex', '_DissolveTex', '_ColorRamp'],
    VFXRadialBlur: ['_MaskTex'],
    VFXDitherAlpha: [
      '_MainTex',
      '_NormalMap',
      '_DisturbTex1',
      '_MaskTex',
      '_DissolveTex',
      '_MainTex2',
      '_OffsetTex',
      '_OffsetMaskTex',
      '_SequenceNormalMap',
    ],
    VFXDitherAlphaNoLighting: [
      '_MainTex',
      '_DisturbTex1',
      '_MaskTex',
      '_DissolveTex',
      '_MainTex2',
      '_OffsetTex',
      '_OffsetMaskTex',
    ],
    LitEffect: [
      '_BaseColorMap',
      '_NormalMap',
      '_MROMap',
      '_EmissiveMap',
      '_ParallaxMap',
      '_ParallaxNoiseMap',
      '_DissolveTex',
      '_DetailMap',
      '_PositionTexture',
      '_RotationTexture',
    ],
    // The main map under the tint, and the layers of the features the entity effects use: the
    // mask (alpha), the blend (additive color flow) and the dissolve noise
    VFXAdvance: ['_MainTex', '_BlendTex', '_MaskTex', '_DissolveTex'],
    VFXCaptureMesh: ['_MainTex', '_MaskTex', '_DissolveTex'],
    VFXWater: ['_MainTex', '_DisturbTex1', '_OffsetTex'],
    VFXWaterRefract: [
      '_MainTex',
      '_NormalMap',
      '_MaskTex',
      '_DisturbTex1',
      '_DissolveTex',
      '_OffsetTex',
      '_PositionTexture',
    ],
    VFXCharacterOutline: [],
    VFXCharacterGrowing: [],
    // The shape mask (.r) and the noise
    FogSimple: ['_MainTex', '_NoiseTex'],
    // _USE_MAINTEX, _USE_DISTURB, _USE_BLEND, _USE_WEIGHT and _USE_EMISSIVE are not
    // implemented: no shipped material enables them
    VFXSmoke_SixWay: ['_PositiveAxesLightmap', '_NegativeAxesLightmap', '_MaskTex', '_DissolveTex'],
    // _USE_NOISE3D's 3D noise is not implemented: no shipped material enables it
    VFXFakeVolumeFog: [],
    VFXDecal: [
      '_MainTex',
      '_MaskTex',
      '_BlendTex',
      '_DisturbTex1',
      '_DissolveTex',
      '_WeightTex',
      '_DepthTex',
      '_CrackMask',
      '_CrackNoiseTex',
    ],
    Leaf: ['_BaseColorMap', '_NormalMap'],
  };

// A slot whose role differs in one variant from the registry's. The registry classifies a slot
// by what the standard shaders read from it, but a property name means what its shader does
// with it: the shadow shells' _BaseMap is the density strip their _UseGrayAsAlpha reads from R
// (small vertical gradients), data like every other mask. Decoded as a color, the eye shell's 0.53 mid density becomes 0.25 and the shadow
// under the upper lid all but disappears.
const HGRP_VARIANT_SLOT_OVERRIDES: Partial<
  Record<HGRPShaderVariant, Readonly<Record<string, Partial<HGRPTextureSlot>>>>
> = {
  CharacterNPR_OverlayShadow: { _BaseMap: { srgb: false } },
  // VFXAdvance's Properties defaults: _BlendTex = "black" (no flow), _MaskTex = "white" (no mask)
  VFXAdvance: { _BlendTex: { unset: 'black' }, _MaskTex: { unset: 'white' } },
  // VFXCaptureMesh's Properties default: _MaskTex = "white"
  VFXCaptureMesh: { _MaskTex: { unset: 'white' } },
  VFXSmoke_SixWay: { _MaskTex: { unset: 'white' } },
  // VFXDecal's Properties defaults: every map "white" but _BlendTex "black"
  VFXDecal: {
    _MainTex: { unset: 'white' },
    _MaskTex: { unset: 'white' },
    _BlendTex: { unset: 'black' },
    _DisturbTex1: { unset: 'white' },
  },
};

export function hgrpVariantSlot(variant: HGRPShaderVariant, slot: string): HGRPTextureSlot {
  return { ...HGRP_TEXTURE_SLOTS[slot], ...HGRP_VARIANT_SLOT_OVERRIDES[variant]?.[slot] };
}

// Whether a material's texture in `slot` is sampled through an sRGB view
export function hgrpSlotSrgb(
  material: Pick<HGRPMaterialDescriptor, 'variant' | 'textureSrgb'>,
  slot: string,
): boolean {
  return material.textureSrgb[slot] ?? hgrpVariantSlot(material.variant, slot).srgb;
}

// Listed slots whose shading this renderer does not implement yet, with what is missing. The
// presets declare them and the authored shader reads them, so dropping the slot would hide a gap
// in the reproduction rather than remove waste. Delete an entry in the same commit that adds
// the WGSL sampling it — the shader catalog test fails if a listed slot is sampled, or if an
// unlisted slot is bound without being sampled.
export const HGRP_UNIMPLEMENTED_SLOTS: Partial<
  Record<HGRPShaderVariant, Readonly<Record<string, string>>>
> = {
  CharacterNPR_Skin: {
    _EmotionMap:
      'expression overlay library (two soft blush pairs and a dark mouth block, alpha-authored; ' +
      'the face mesh has a single UV set and the atlas rects do not align with it): the ' +
      'index -> rect table and the UV transform did not survive the export, and the ' +
      '_EmotionIndex/_EmotionBlend driver channel (Stage G) does not exist yet',
  },
};

// Stable id of a slot across variants — its index in the HGRP_TEXTURE_SLOTS registry. The
// material debug view selects a slot by this id (renderer/sceneSettings.ts), and the generated
// per-permutation debug fragment switches on it (wgsl.ts).
export function hgrpDebugSlotId(slot: string): number {
  const index = Object.keys(HGRP_TEXTURE_SLOTS).indexOf(slot);
  if (index < 0) {
    throw new Error(`HGRP contract: unregistered slot ${slot}`);
  }
  return index;
}

export const HGRP_SAMPLER_BINDINGS = { base: 1, ramp: 2 } as const;

export const HGRP_TEXTURE_BINDING_START = 3;

// Unity's import defaults, the state of a texture the export names no settings for.
export const HGRP_DEFAULT_SAMPLER_STATE: Readonly<UnitySamplerState> = {
  wrapU: 0,
  wrapV: 0,
  filterMode: 1,
  aniso: 1,
};

// Variants whose shader samples every slot through that texture's own sampler state (Unity's
// `SAMPLER(sampler_<Tex>)`): the effect shaders, where an authored wrap carries the picture — a
// clamped radial mask stops at its rim, repeated it lights the quad's corners. Each slot then
// has its own sampler binding beside its texture. The character family keeps the two shared
// samplers: its shaders name inline states per role (LinearClamp for the eye's base
// map, the matcap, the shadow shells; LinearRepeat for the eye's ramp) that do not follow the
// textures' import settings, and CharacterNPR_VFX binds inline states
// (MirrorOnce, PointClamp) that no exported texture carries. A slot's sampler counts against the
// 16 samplers per stage beside the two shared ones and the frame groups' four, so a variant here
// must list at most 10 slots (the shader catalog test checks it).
export const HGRP_TEXTURE_SAMPLED_VARIANTS: ReadonlySet<HGRPShaderVariant> = new Set([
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
  'VFXDecal',
  'FogSimple',
  'VFXSmoke_SixWay',
  'Leaf',
]);

// A slot's own sampler sits at this offset from its texture binding, past every variant's
// table, so a slot's two bindings move together.
export const HGRP_SLOT_SAMPLER_BINDING_OFFSET = 32;

// WGSL identifier of a slot's texture binding: `_ShadowLutTex` -> `shadow_lut_tex`,
// `_SDFLightmap` -> `sdf_lightmap`, `_DisturbTex1` -> `disturb_tex1`.
export function hgrpTextureWgslName(slot: string): string {
  return slot
    .replace(/^_/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();
}

export interface HGRPTextureBinding {
  binding: number;
  slot: string;
  wgslName: string;
  unset?: HGRPUnsetTexture;
  // The slot's own sampler, in a variant of HGRP_TEXTURE_SAMPLED_VARIANTS
  sampler?: { binding: number; wgslName: string };
}

// Every slot of a variant's table with its binding number (the all-on permutation).
export function hgrpAllTextureBindings(variant: HGRPShaderVariant): HGRPTextureBinding[] {
  return HGRP_TEXTURE_SLOTS_BY_VARIANT[variant].map((slot, i) => {
    const slotDef = hgrpVariantSlot(variant, slot);
    const binding = HGRP_TEXTURE_BINDING_START + i;
    const wgslName = hgrpTextureWgslName(slot);
    return {
      binding,
      slot,
      wgslName,
      unset: slotDef.unset,
      sampler:
        HGRP_TEXTURE_SAMPLED_VARIANTS.has(variant) && !slotDef.noSampler
          ? { binding: binding + HGRP_SLOT_SAMPLER_BINDING_OFFSET, wgslName: `${wgslName}_sampler` }
          : undefined,
    };
  });
}

// The slots a permutation binds: ungated slots plus those a enabled subsystem consumes on the
// variant.
export function hgrpTextureBindings(permutation: HGRPPermutation): HGRPTextureBinding[] {
  return hgrpAllTextureBindings(permutation.variant).filter((binding) =>
    hgrpSlotOwners(binding.slot, permutation.variant).some(
      (owner) => owner.tier !== 'static' || permutation.enabled.includes(owner.id),
    ),
  );
}

// What an alpha-tested material's shadow caster cuts with — the ShadowCaster pass
// discards where `alpha x _BaseColor.a < _AlphaClipThreshold`, the
// same cutout the surface shows: _BaseMap's alpha on uv0 tiled by _BaseMap_ST, or under the UV2
// color the strand mask's alpha on raw UV1 one mip sharper. Casting the cutout geometry solid
// shades every fur card, lace and hair card under the full rectangles of the ones above it.
// _ViewFade (only wolfgd's tail sets it) is left out: the caster sees the light, not the camera.
export interface HGRPShadowCutout {
  slot: '_BaseMap' | '_ExtraAlphaMask';
  srgb: boolean;
  uvSet: 0 | 1;
  st: [number, number, number, number];
  mipBias: number;
  threshold: number;
  baseAlpha: number;
}

export function hgrpShadowCutout(material: HGRPMaterialDescriptor): HGRPShadowCutout {
  const uv2Color = material.permutation.enabled.includes('uv2Color');
  const slot = uv2Color ? '_ExtraAlphaMask' : '_BaseMap';
  const st = material.colors._BaseMap_ST ?? [1, 1, 0, 0];
  return {
    slot,
    srgb: hgrpSlotSrgb(material, slot),
    uvSet: uv2Color ? 1 : 0,
    st: uv2Color ? [1, 1, 0, 0] : [st[0], st[1], st[2], st[3]],
    mipBias: uv2Color ? -1 : 0,
    threshold: material.alphaCutoff,
    baseAlpha: material.colors._BaseColor?.[3] ?? 1,
  };
}

// Whether a material's draws go into the character shadow map. Blend materials do not occlude (the
// energy wings, the shadow shells). The strand cards — the UV2-color materials (purrche's furcard,
// dapan's belly, wolfgd's tail) — are left out as well, an inference rather than a read value:
// casting is decided per renderer (shadowCastingMode), which the export does not carry, and with
// the reference filter and the cards cutting exactly as the ShadowCaster pass does, their layers
// still shade one another into a dark speckle the reference fur does not show (workbook
// 2026-12-02-purrche-fur). They still RECEIVE the shadow: their shaders read _ScreenSpaceShadowMask
// and _DisableSelfShadow is 0 on all of them.
export function hgrpCastsCharacterShadow(material: HGRPMaterialDescriptor): boolean {
  return (
    hgrpVariantCastsShadow(material.variant) &&
    material.alphaMode !== 'blend' &&
    !material.permutation.enabled.includes('uv2Color')
  );
}
