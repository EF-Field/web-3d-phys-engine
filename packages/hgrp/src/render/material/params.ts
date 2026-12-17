import type { HGRPMaterialDescriptor, HGRPShaderVariant } from './descriptor';
import { hgrpPermutationEnables } from './permutation';
import type { HGRPSubsystemId } from './subsystems';
import {
  BLACK_OPAQUE,
  color,
  f32,
  float,
  HGRPParamsStruct,
  HGRPUniformField,
  readHGRPParam,
  TOGGLE,
  HGRPVec4,
  vec4,
  vector,
  WHITE,
  ZERO4,
} from './primitives';

// The uniform field tables: one struct per parameter vocabulary. Every fact the binder, the
// generated WGSL structs and the calibration GUI need about a field lives on its row —
// including the composite pack rule when a field is computed from several preset keys.

// ---------------------------------------------------------------------------------------
// HGRPMaterialParams — the CharacterNPR family (npr / skin / hair / eye)
// ---------------------------------------------------------------------------------------

// Field order is the uniform byte order. It is historical, not grouped by subsystem. The
// struct is shared by every permutation of its variants — the pass shaders (outline, eye
// overlay, brow-through, hair stencil) read the same buffer through one declaration — so a
// static subsystem's gate is not a field here (permutation.ts) while its numeric parameters
// stay, packed whether or not the subsystem is on.

const BASE_COLOR = color('_BaseColor', WHITE, true);
const HAIR_BASE_TINT = color('_HairBaseTintColor', WHITE);
const SDF_RIM_COLOR = color('_SDFRimColor', WHITE, true);
// The _ColorAdjustmentRim* trio is read only under _EnableVFXColorAdjustment, the standard
// shader's last step before exposure (hgrp-shading-model §1.11 / §1.21): a numeric gate
// most materials leave off, so they carry no calibration widget.
const RIM_COLOR = color('_ColorAdjustmentRimColor', WHITE);
const RIM_INTENSITY = float('_ColorAdjustmentRimIntensity', 4);

// _HairBaseTintColor pre-multiplies the hair base color (identity in Pelica's preset;
// _HairAddTintColor's target region is unknown and stays unwired — see the param ledger).
function packBaseColor(material: HGRPMaterialDescriptor): HGRPVec4 {
  const base = readHGRPParam(material, BASE_COLOR) as HGRPVec4;
  if (!material.colors[HAIR_BASE_TINT.key]) {
    return base;
  }
  const tint = readHGRPParam(material, HAIR_BASE_TINT) as HGRPVec4;
  return [base[0] * tint[0], base[1] * tint[1], base[2] * tint[2], base[3]];
}

// Both fur kinds cut their shells into strands with the same coverage, at different places: the
// transparent fur (_ALPHABLEND_ON) in its forward fragment against 0.003, the opaque fur
// in the depth prepass (PreGBuffer) against interleaved-gradient noise — a dithered
// coverage — after which its forward pass (_ZTest Equal) shades the survivors solid,
// with no noise in the transmission lift.
function packFurStrands(material: HGRPMaterialDescriptor): number {
  return hgrpFurPrepass(material) ? 0 : 1;
}

// The opaque fur's strand cut runs in a depth-only pre-draw (HGRPDepthPrepassStage), and its main
// draw tests Equal against the depth that left, writing none.
export function hgrpFurPrepass(material: HGRPMaterialDescriptor): boolean {
  return material.alphaMode !== 'blend' && hgrpPermutationEnables(material.permutation, 'fur');
}

// The transparent fur shells whose slow lighting can come from the vertices
// (lighting/hgrp_vertex_light.wgsl): that path carries no second specular layer, stretched
// highlight or matcap.
export function hgrpFurShells(material: HGRPMaterialDescriptor): boolean {
  const has = (id: HGRPSubsystemId) => hgrpPermutationEnables(material.permutation, id);
  return (
    material.alphaMode === 'blend' &&
    material.variant === 'CharacterNPR' &&
    has('fur') &&
    !has('clearCoat') &&
    !has('anisotropy') &&
    !has('matcapReflection')
  );
}

const DEPTH_PREPASS_VARIANTS: ReadonlySet<HGRPShaderVariant> = new Set<HGRPShaderVariant>([
  'CharacterNPR',
  'CharacterNPR_Skin',
  'CharacterNPR_Hair',
  'CharacterNPR_Eye',
]);

// Whether a material can be pre-drawn depth-only with exactly its main draw's discards
// (passes/hgrp_depth_prepass.wgsl), its main draw then testing Equal. The effect variants cut
// their own way, and an alpha-tested eye would clip at its parallax-shifted uv: those keep
// writing their own depth.
export function hgrpDepthPrepass(material: HGRPMaterialDescriptor): boolean {
  return (
    material.alphaMode !== 'blend' &&
    DEPTH_PREPASS_VARIANTS.has(material.variant) &&
    !(material.variant === 'CharacterNPR_Eye' && material.alphaMode === 'mask')
  );
}

// Whether a pre-drawn material's main draw can discard: the alpha clip, the hair's brow cut-out,
// the character dissolve.
export function hgrpDiscards(material: HGRPMaterialDescriptor): boolean {
  return (
    material.alphaMode === 'mask' ||
    hgrpPermutationEnables(material.permutation, 'browThrough') ||
    hgrpPermutationEnables(material.permutation, 'characterDissolve')
  );
}

// Whether every strand of a hair yields to the brow: drawn under it with no mask to pick the
// strands (textures.ts `_HairBrowMask` unset). Its main draw would discard every pixel, so
// HGRPHairUnderBrowStage alone draws it.
export function hgrpHairYieldsWhole(material: HGRPMaterialDescriptor): boolean {
  return (
    hgrpPermutationEnables(material.permutation, 'browThrough') &&
    material.textures._HairBrowMask === undefined
  );
}

// alpha_cutoff doubles as the clip switch: 0 disables the discard in the shader.
function packAlphaCutoff(material: HGRPMaterialDescriptor): number {
  return material.alphaMode === 'mask' ? material.alphaCutoff : 0;
}

// VFX_CHARACTER_DISSOLVE's properties, declared alike by the CharacterNPR family and
// CharacterNPR_VFX (in their Properties blocks): the hook reads the same names
// from either block.
const CHARACTER_DISSOLVE_FIELDS: readonly HGRPUniformField[] = [
  vec4(
    'dissolve_tex_st',
    'characterDissolve',
    vector('_DissolveTex_ST', [1, 1, 0, 0]),
    'tiling xy, offset zw of the dissolve noise',
  ),
  vec4(
    'dissolve_emissive_color',
    'characterDissolve',
    color('_DissolveEmissiveColor', BLACK_OPAQUE, false, 'linear'),
    '[HDR] edge color, uploaded as stored',
  ),
  vec4(
    'cut_off_direction',
    'characterDissolve',
    vector('_CutOffDirection', [0, 1, 0, 0]),
    'world-space axis the cut runs along',
  ),
  f32(
    'dissolve_use_view_uv',
    'characterDissolve',
    float('_DissolveUseViewUV', 0),
    'lerp from the mesh uv to the view-space offset from the object origin',
  ),
  f32('dissolve_edge_sharp', 'characterDissolve', float('_DissolveEdgeSharp', 0)),
  f32(
    'dissolve_schedule_offset',
    'characterDissolve',
    float('_DissolveScheduleOffset', 0),
    'dissolve progress: 0 keeps everything, 1 dissolves everything',
  ),
  f32('dissolve_emissive_edge', 'characterDissolve', float('_DissolveEmissiveEdge', 0)),
  f32('dissolve_uv_set', 'characterDissolve', float('_DissolveUVSet', 0), '0 uv0, 1 uv1'),
  f32('use_cut_off', 'characterDissolve', float('_UseCutOff', 0)),
  f32('cut_off_pos_y', 'characterDissolve', float('_CutOffPosY', 0)),
  f32('use_dissolve', 'characterDissolve', float('_UseDissolve', 0)),
];

export const HGRP_MATERIAL_PARAMS: HGRPParamsStruct = {
  structName: 'HGRPMaterialParams',
  uniformVar: 'hgrp_material',
  variants: ['CharacterNPR', 'CharacterNPR_Skin', 'CharacterNPR_Hair', 'CharacterNPR_Eye'],
  header:
    'HGRP material uniform block, shared by the CharacterNPR-family variant shaders and the\n' +
    'outline shader.',
  fields: [
    {
      name: 'base_color',
      type: 'vec4',
      subsystem: 'base',
      params: [BASE_COLOR, HAIR_BASE_TINT],
      pack: packBaseColor,
      comment: '_BaseColor, pre-multiplied by _HairBaseTintColor on hair',
    },
    vec4('rim_color', 'colorAdjustment', RIM_COLOR),
    {
      name: 'alpha_cutoff',
      type: 'f32',
      subsystem: 'surface',
      params: [],
      pack: packAlphaCutoff,
      comment: '_AlphaClipThreshold when alphaMode is mask; 0.0 = alpha clip disabled',
    },
    f32(
      'shadow_color_brightness',
      'shadow',
      float('_ShadowColorBrightness', 1, { min: 0, max: 2, step: 0.01 }),
    ),
    f32(
      'shadow_color_saturation',
      'shadow',
      float('_ShadowColorSaturation', 1, { min: 0, max: 3, step: 0.01 }),
    ),
    f32('bump_scale', 'normal', float('_BumpScale', 1, { min: 0, max: 3, step: 0.01 })),
    f32('rim_intensity', 'colorAdjustment', RIM_INTENSITY),
    f32('rim_width', 'colorAdjustment', float('_ColorAdjustmentRimWidth', 0.35)),
    f32(
      'smoothness',
      'spec',
      float('_Smoothness', 0.5, { min: 0, max: 1, step: 0.01 }),
      "roughness = 1 - smoothness; the metallic-gloss map's A channel replaces it",
    ),
    f32(
      'specular',
      'spec',
      float('_Specular', 1, { min: 0, max: 2, step: 0.01 }),
      "dielectric F0 = 0.04 x specular; the metallic-gloss map's G channel replaces it",
    ),
    f32(
      'aniso_intensity',
      'hairBand',
      float('_AnisotropyIntensity', 1, { min: 0, max: 8, step: 0.05 }),
      'primary Kajiya-Kay lobe strength (x 5 x F0)',
    ),
    f32(
      'matcap_normal_scale',
      'eyeMatcap',
      float('_MatcapNormalScale', 1, { min: 0, max: 2, step: 0.01 }),
      'xy scale of the sphere normals the eye shader derives from its UV disc',
    ),
    vec4('emission_color', 'emission', color('_EmissionColor', BLACK_OPAQUE, true)),
    f32(
      'emission_brightness',
      'emission',
      float('_EmissionBrightness', 1, { min: 0, max: 40, step: 0.1 }),
      'HDR-scaled (8-30 in presets); the tonemap shoulder absorbs it',
    ),
    f32(
      'outline_width',
      'outline',
      float('_OutlineWidth', 0, { min: 0, max: 3, step: 0.01 }),
      'stroke width, about 2 mm per unit in world space with a half-pixel floor',
    ),
    f32(
      'outline_color_brightness',
      'outline',
      float('_OutlineColorBrightness', 0.5, { min: 0, max: 2, step: 0.01 }),
    ),
    f32(
      'outline_color_saturation',
      'outline',
      float('_OutlineColorSaturation', 1, { min: 0, max: 3, step: 0.01 }),
    ),
    f32(
      'eye_highlight',
      'eyeHighlight',
      float('_EyeHighLight', 0, TOGGLE),
      'gates the _EyeHighLightColor / _EyeScatteringColor albedo multipliers (iris only)',
    ),
    f32(
      'outline_offset_z',
      'outline',
      float('_OutlineOffsetZ', 0, { min: 0, max: 1, step: 0.01 }),
      'pushes the hull 0.1 m per unit down the view ray (depth only) so inner lines recede',
    ),
    // The three eye colors are the shader's [HDR] properties: stored linear, read as stored
    // (the iris matched the reference renders that way; primitives.ts HGRPColorSpace).
    vec4('matcap_color', 'eyeMatcap', color('_MatcapColor', WHITE, true, 'linear')),
    vec4(
      'eye_highlight_color',
      'eyeHighlight',
      color('_EyeHighLightColor', WHITE, false, 'linear'),
      'HDR (~2.2) albedo multiplier outside the UV disc',
    ),
    vec4(
      'eye_scattering_color',
      'eyeScatter',
      color('_EyeScatteringColor', WHITE, false, 'linear'),
      'HDR albedo multiplier where the base alpha is set',
    ),
    f32(
      'line_amount',
      'hairLines',
      float('_LineAmount', 300, { min: 0, max: 600, step: 1 }),
      'square-wave strand pattern along u when _UseLineMap is off',
    ),
    f32(
      'line_intensity',
      'hairLines',
      float('_LineIntensity', 0, { min: 0, max: 1, step: 0.01 }),
      'darkening of the strand lines',
    ),
    f32(
      'line_range',
      'hairLines',
      float('_LineRange', 1, { min: 0, max: 1, step: 0.01 }),
      'line lobe width: exponent int(200 (1 - range))',
    ),
    f32(
      'line_saturation',
      'hairLines',
      float('_LineSaturation', 1, { min: 0, max: 2, step: 0.01 }),
      'saturation of the darkened lines',
    ),
    f32(
      'line_value',
      'hairLines',
      float('_LineValue', 1, { min: 0, max: 2, step: 0.01 }),
      'line lobe shift (2v - 1 along the specular normal)',
    ),
    // The silk stockings (_SILK_STOCKINGS, lighting/hgrp/silk_stockings.wgsl). The presets also
    // carry stale _Pantyhose* keys from an older shader; the 1.7.2 shader reads _SilkStockings*.
    f32(
      'silk_specular_int',
      'silkStockings',
      float('_SilkStockingsSpecularInt', 5, { min: 0, max: 10, step: 0.01 }),
      'scale of the anisotropic lobe (GGX D clamped at 20); shader default 5, presets 0.05-4',
    ),
    f32(
      'silk_specular_value',
      'silkStockings',
      float('_SilkStockingsSpecularValue', 2, { min: -2, max: 2, step: 0.01 }),
      'view-direction weight added to the half vector the lobe is evaluated at',
    ),
    f32(
      'silk_aniso_direction',
      'silkStockings',
      float('_SilkStockingsAnisoDirection', 0, { min: -1, max: 1, step: 0.01 }),
      'anisotropy sign and amount, -1..1, mixed toward 0.5 by the base alpha',
    ),
    f32(
      'aniso_value',
      'hairBand',
      float('_AnisotropyValue', 0.35, { min: 0, max: 1, step: 0.01 }),
      'primary lobe shift (2v - 1 along the specular normal)',
    ),
    f32(
      'parallax_scale',
      'eyeParallax',
      float('_ParallaxScale', 0, { min: 0, max: 0.5, step: 0.001 }),
      'iris depth-parallax UV shift inside the disc, a quarter along v; part of the matcap path',
    ),
    vec4(
      'silk_color',
      'silkStockings',
      color('_SilkStockingsColor', BLACK_OPAQUE, true),
      'edge color the coverage lerps toward; a offsets the sheerness (1 = the base alpha as painted)',
    ),
    vec4(
      'highlight_vector',
      'skinHighlight',
      vector('_HighlightMapVector', ZERO4),
      'hl_M UV offset (xy)',
    ),
    // The eye shader reads _EyeTintColor only under _CUSTOMIZE_AVATAR, which this renderer does not
    // implement; packed, unread, no widget.
    vec4('eye_tint_color', 'eyeTint', color('_EyeTintColor', WHITE)),
    f32(
      'hair_brow_mask_threshold',
      'browThrough',
      float('_HairBrowMaskThreshold', 0.5, { min: 0, max: 1, step: 0.01 }),
      'the hair yields to the brow where _HairBrowMask.r falls below this',
    ),
    f32(
      'spec_bump_scale',
      'hairSplitNormal',
      float('_SpecBumpScale', 1, { min: 0, max: 3, step: 0.01 }),
      'xy scale of the hair specular normal (_SplitNormalMap.ba)',
    ),
    vec4(
      'sdf_rim_color',
      'sdf',
      SDF_RIM_COLOR,
      'albedo tint at grazing view inside the _SDFMask.r zone (hgrp-shading-model §2)',
    ),
    f32(
      'metallic',
      'spec',
      float('_Metallic', 0, { min: 0, max: 1, step: 0.01 }),
      "the metallic-gloss map's R channel replaces it",
    ),
    f32(
      'skin_rim_off_scale',
      'sdf',
      float('_SkinRimOffScale', 0.5, { min: 0, max: 2, step: 0.01 }),
      '_SDFRimColor weight where _SDFMask.b = 1',
    ),
    f32(
      'face_rim_off_scale',
      'sdf',
      float('_FaceRimOffScale', 1, { min: 0, max: 2, step: 0.01 }),
      '_SDFRimColor weight where _SDFMask.b = 0',
    ),
    {
      name: 'object_frame_joint',
      type: 'f32',
      subsystem: 'sdf',
      params: [],
      pack: (material) => material.objectFrameJoint ?? -1,
      comment:
        'HGRPMaterialDescriptor.objectFrameJoint: palette index of the joint whose frame is the ' +
        "material's object space (the head for the face and hair), -1 = the model frame",
    },
    f32(
      'aniso_value2',
      'hairBand',
      float('_AnisotropyValue2', 0.4, { min: 0, max: 1, step: 0.01 }),
      'secondary lobe shift (2v - 1 along the specular normal)',
    ),
    f32(
      'aniso_range2',
      'hairBand',
      float('_AnisotropyRange2', 0, { min: -0.1, max: 1, step: 0.01 }),
      'secondary lobe width: exponent int(200 (1 - range))',
    ),
    f32(
      'aniso_edge_fade',
      'hairBand',
      float('_AnisotropyEdgeFade', 1, { min: 0, max: 8, step: 0.05 }),
      'power of the horizontal object-space n.v that fades every lobe',
    ),
    f32(
      'aniso_dir_x',
      'hairBand',
      float('_AnisotropyDirX', 0, { min: -1, max: 1, step: 0.01 }),
      'x tilt of the object-space up the strands run along',
    ),
    vec4(
      'aniso_color2',
      'hairBand',
      color('_AnisotropyColor2', BLACK_OPAQUE, true),
      'secondary lobe color, scaled by the smoothness',
    ),
    vec4(
      'line_map_st',
      'hairLines',
      vector('_LineMap_ST', [1, 1, 0, 0]),
      '_LineMap tiling (xy) and offset (zw); Unity default when the preset carries none',
    ),
    f32(
      'silk_min_affect',
      'silkStockings',
      float('_SilkStockingsMinAffect', 0.05, { min: 0, max: 0.49, step: 0.01 }),
      'coverage facing the viewer',
    ),
    f32(
      'silk_max_affect',
      'silkStockings',
      float('_SilkStockingsMaxAffect', 0.9, { min: 0.5, max: 0.9, step: 0.01 }),
      'coverage at grazing angles',
    ),
    f32(
      'silk_spec_falloff',
      'silkStockings',
      float('_SilkStockingsSpecularFalloff', 0.8, { min: 0, max: 1, step: 0.01 }),
      'how much the sheerness cancels the anisotropy',
    ),
    // The character VFX layer (_EnableCharacterVFX; lighting/hgrp/vfx_special.wgsl). The three
    // colors are HDR in the presets (Laevatian's blend tint 8.5, Ardelia's tint x intensity
    // 64.6), so they stay preset-driven, as do the structural switches (UV set, alpha source,
    // warp, fresnel normal); the calibration scalars carry the shader's Properties ranges.
    vec4(
      'vfx_color',
      'vfxSpecial',
      color('_VFXColor', WHITE),
      'rgb x intensity is the layer tint, a x alpha its coverage',
    ),
    vec4(
      'vfx_blend_tint',
      'vfxSpecial',
      color('_VFXBlendTint', WHITE),
      'HDR tint of the blend map flow; a scales its coverage',
    ),
    vec4(
      'vfx_fresnel_color',
      'vfxSpecial',
      color('_VFXFresnelColor', WHITE),
      'rgb the fresnel and dissolved-edge color, a the fresnel weight',
    ),
    vec4(
      'vfx_special_param',
      'vfxSpecial',
      vector('_VFXSpecialParam', ZERO4),
      'UV scroll per second: xy the main map, zw the blend map',
    ),
    vec4(
      'vfx_main_tex_st',
      'vfxSpecial',
      vector('_VFXSpecialMainTex_ST', [1, 1, 0, 0]),
      '_VFXSpecialMainTex tiling (xy) and offset (zw)',
    ),
    vec4(
      'vfx_blend_tex_st',
      'vfxSpecial',
      vector('_VFXSpecialBlendTex_ST', [1, 1, 0, 0]),
      '_VFXSpecialBlendTex tiling (xy) and offset (zw)',
    ),
    f32(
      'vfx_color_intensity',
      'vfxSpecial',
      float('_VFXColorIntensity', 1, { min: 1, max: 100, step: 0.1 }),
    ),
    f32(
      'vfx_color_alpha',
      'vfxSpecial',
      float('_VFXColorAlpha', 1, { min: 0, max: 10, step: 0.01 }),
    ),
    f32(
      'vfx_main_uv_set',
      'vfxSpecial',
      float('_VFXMainUVSet', 0),
      '0 = uv0, 1 = the second UV set; the polar / screen modes (2, 3) are not reproduced',
    ),
    f32(
      'vfx_main_tex_as_alpha',
      'vfxSpecial',
      float('_UseVFXMainTexAsAlpha', 0),
      'the main map is coverage only (its R); the tint alone colors the layer',
    ),
    f32(
      'vfx_blend_r_disturb',
      'vfxSpecial',
      float('_VFXSpecialBlendTexRForDisturb', 1),
      'how far the blend map R warps the main map UV',
    ),
    f32('vfx_fresnel_use_normal_map', 'vfxSpecial', float('_VFXFresnelUseNormalMap', 0)),
    f32(
      'vfx_fresnel_bias',
      'vfxSpecial',
      float('_VFXFresnelBias', 0, { min: -1, max: 2, step: 0.01 }),
    ),
    f32(
      'vfx_fresnel_affect_opacity',
      'vfxSpecial',
      float('_VFXFresnelAffectOpacity', 1, { min: 0, max: 1, step: 0.01 }),
    ),
    f32(
      'vfx_fresnel_power',
      'vfxSpecial',
      float('_VFXFresnelPower', 1, { min: 1, max: 100, step: 0.1 }),
    ),
    f32(
      'vfx_fresnel_flip',
      'vfxSpecial',
      float('_VFXFresnelFlip', 0.001, { min: 0, max: 1, step: 0.001 }),
      '0 = the layer follows the edges, 1 = the facing surface',
    ),
    f32(
      'vfx_dissolve_offset',
      'vfxSpecial',
      float('_SpecialDissolveScheduleOffset', 0, { min: 0, max: 2, step: 0.01 }),
      'dissolve threshold on the blend map R: 2.02 x offset - 1.01',
    ),
    // Texture tiling / offset the preset carries for a non-identity _ST (material-preset.mjs).
    // _BaseMap_ST is applied to uv0 once, in the vertex stage — every other
    // sampler of the material reads that tiled uv0 and composes its own _ST on top.
    vec4(
      'base_map_st',
      'base',
      vector('_BaseMap_ST', [1, 1, 0, 0]),
      'uv0 tiling (xy) and offset (zw) of the whole material, applied in the vertex stage',
    ),
    vec4(
      'fur_map_st',
      'fur',
      vector('_FurMap_ST', [1, 1, 0, 0]),
      '_FurMap tiling (x, both axes) and offset (zw)',
    ),
    vec4(
      'fur_dye_map_st',
      'furDye',
      vector('_FurDyeMap_ST', [1, 1, 0, 0]),
      '_FurDyeMap tiling (xy) and offset (zw), over the un-tiled uv0',
    ),
    // Fur (_UseCharacterFur; lighting/hgrp/fur.wgsl): Properties ranges; the direction-map
    // switch is structural and stays preset-driven.
    f32(
      'fur_length_intensity',
      'fur',
      float('_FurLengthIntensity', 1, { min: 0.001, max: 6, step: 0.01 }),
      'shell extrusion: 1 cm x layer x the direction map alpha, per unit',
    ),
    f32(
      'fur_ao',
      'fur',
      float('_FurAO', 1, { min: 0, max: 1, step: 0.01 }),
      'root darkening, fading out toward the tips',
    ),
    f32(
      'fur_cutoff_start',
      'fur',
      float('_FurCutoffStart', 0, { min: 0, max: 1, step: 0.01 }),
      'strand cutoff at the root',
    ),
    f32(
      'fur_cutoff_end',
      'fur',
      float('_FurCutoffEnd', 1, { min: 0, max: 1, step: 0.01 }),
      'strand cutoff at the tip',
    ),
    f32(
      'fur_edge_fade',
      'fur',
      float('_FurEdgeFade', 0, { min: 0, max: 1, step: 0.01 }),
      'fades the shells at grazing angles',
    ),
    f32(
      'fur_gravity_strength',
      'fur',
      float('_FurGravityStrength', 0, { min: 0, max: 1, step: 0.01 }),
      'bends the extrusion toward world down',
    ),
    f32(
      'fur_tt_intensity',
      'fur',
      float('_FurTTIntensity', 0.5, { min: 0, max: 1, step: 0.01 }),
      'transmission: lifts the ramp coordinate toward the tips',
    ),
    f32('fur_sharpen', 'fur', float('_FurSharpen', 0, TOGGLE), 'sqrt on the cutoff'),
    f32(
      'fur_noise',
      'fur',
      float('_FurNoise', 0, TOGGLE),
      'per-layer UV jitter of the strands, and their backlit lift',
    ),
    f32('fur_dir_map_enable', 'fur', float('_FurDirMapEnable', 0)),
    f32(
      'fur_dye_intensity',
      'furDye',
      float('_FurDyeIntensity', 1, { min: 0, max: 1, step: 0.01 }),
      'weight of the screened dye map',
    ),
    vec4('clear_coat_color', 'clearCoat', color('_ClearCoatColor', WHITE), 'tints the coat F0'),
    f32(
      'clear_coat_smoothness',
      'clearCoat',
      float('_ClearCoatSmoothness', 0.95, { min: 0, max: 1, step: 0.01 }),
    ),
    f32(
      'clear_coat_metallic',
      'clearCoat',
      float('_ClearCoatMetallic', 0, { min: 0, max: 1, step: 0.01 }),
      'F0 from 0.04 (lacquer) to the coat color (metal flake)',
    ),
    f32(
      'clear_coat_normal_mode',
      'clearCoat',
      float('_ClearCoatNormalMode', 0, TOGGLE),
      '0 the vertex normal, 1 the mapped normal',
    ),
    vec4(
      'anisotropy_color_additional',
      'anisotropy',
      color('_AnisotropyColorAdditional', [0.2, 0.2, 0.2, 1]),
      'the second lobe over F0',
    ),
    f32(
      'anisotropy_direction_main',
      'anisotropy',
      float('_AnisotropyDirectionMain', 0, { min: -1, max: 1, step: 0.01 }),
      'stretch of the main lobe: + along the tangent, - along the bitangent',
    ),
    f32(
      'anisotropy_direction_additional',
      'anisotropy',
      float('_AnisotropyDirectionAdditional', 0, { min: -1, max: 1, step: 0.01 }),
    ),
    f32(
      'anisotropy_offset_additional',
      'anisotropy',
      float('_AnisotropyOffsetAdditional', 0, { min: -1, max: 1, step: 0.01 }),
      'leans the second lobe toward the view',
    ),
    f32(
      'anisotropy_intensity_multiplier',
      'anisotropy',
      float('_AnisotropyIntensityMultiplier', 1, { min: 0, max: 2, step: 0.01 }),
      'scales the dielectric F0 where G is set',
    ),
    f32(
      'anisotropy_use_geometry_tangent',
      'anisotropy',
      float('_AnisotropyUseGeometryTangent', 1, TOGGLE),
      '1 the mesh tangent, 0 the horizontal cross(N, up)',
    ),
    vec4(
      'stylized_fresnel_color',
      'stylizedFresnel',
      color('_StylizedFresnelColor', ZERO4),
      'the rim color; a its emission',
    ),
    vec4(
      'stylized_fresnel_noise_map_st',
      'stylizedFresnel',
      vector('_StylizedFresnelNoiseMap_ST', [1, 1, 0, 0]),
      'noise tiling (xy) and offset (zw)',
    ),
    f32(
      'stylized_fresnel_pow',
      'stylizedFresnel',
      float('_StylizedFresnelPow', 2, { min: 0, max: 10, step: 0.01 }),
    ),
    f32(
      'stylized_fresnel_hardness',
      'stylizedFresnel',
      float('_StylizedFresnelHardness', 0, { min: 0, max: 1, step: 0.01 }),
    ),
    f32(
      'stylized_fresnel_bias',
      'stylizedFresnel',
      float('_StylizedFresnelBias', 0, { min: -1, max: 1, step: 0.01 }),
    ),
    f32(
      'stylized_fresnel_amount',
      'stylizedFresnel',
      float('_StylizedFresnelAmount', 2, { min: 0, max: 10, step: 0.01 }),
    ),
    f32('stylized_fresnel_invert', 'stylizedFresnel', float('_StylizedFresnelInvert', 0, TOGGLE)),
    f32(
      'stylized_fresnel_use_normal_map',
      'stylizedFresnel',
      float('_StylizedFresnelUseNormalMap', 0, TOGGLE),
    ),
    f32('stylized_uv_set', 'stylizedFresnel', float('_StylizedUVSet', 0), '0 UV0, 1 UV1'),
    f32(
      'stylized_fresnel_noise_use_color',
      'stylizedFresnel',
      float('_StylizedFresnelNoiseUseColor', 0, TOGGLE),
      'noise rgb as the rim color and a as its mask',
    ),
    f32('stylized_fresnel_noise_speed', 'stylizedFresnel', float('_StylizedFresnelNoiseSpeed', 0)),
    f32(
      'stylized_noise_bias_scale',
      'stylizedFresnel',
      float('_StylizedNoiseBiasScale', 0, { min: 0, max: 1, step: 0.01 }),
    ),
    f32(
      'stylized_noise_contrast',
      'stylizedFresnel',
      float('_StylizedNoiseContrast', 1, { min: 0, max: 5, step: 0.01 }),
    ),
    f32(
      'stylized_fresnel_shadow',
      'stylizedFresnel',
      float('_StylizedFresnelShadow', 1, { min: 0, max: 1, step: 0.01 }),
      'weight of the rim on the shadow color',
    ),
    vec4(
      'stroke_map_st',
      'hairStroke',
      vector('_StrokeMap_ST', [1, 1, 0, 0]),
      'stroke map tiling (xy) and offset (zw)',
    ),
    f32(
      'stroke_scale',
      'hairStroke',
      float('_StrokeScale', 1, { min: 0, max: 3, step: 0.01 }),
      'how far the stroke map shifts the bands',
    ),
    vec4(
      'silk_dry_color',
      'silkStockings',
      color('_SilkStockingsDryColor', WHITE),
      'tint of the albedo and the shadow color under the coverage, dry',
    ),
    f32(
      'silk_specular_min_at_min_wetness',
      'silkStockings',
      float('_SilkStockingsSpecularMinAtMinWetness', 0, { min: 0, max: 1, step: 0.01 }),
      'the lobe scale when dry (no weather: always)',
    ),
    f32(
      'silk_advance',
      'silkStockings',
      float('_SilkStockingsAdvance', 0, TOGGLE),
      '_SilkStockingsMask drives the lobe: R its scale, G its anisotropy',
    ),
    vec4(
      'parallax_color',
      'parallax',
      color('_ParallaxColor', BLACK_OPAQUE),
      'HDR color of the parallax glow',
    ),
    vec4(
      'parallax_tex_st',
      'parallax',
      vector('_ParallaxTex_ST', [1, 1, 0, 0]),
      '_ParallaxTex tiling (xy) and offset (zw)',
    ),
    f32(
      'parallax_march_num',
      'parallax',
      float('_ParallaxMarchNum', 3, { min: 1, max: 5, step: 1 }),
      'steps of the march (at most 20)',
    ),
    f32(
      'parallax_use_normal',
      'parallax',
      float('_ParallaxUseNormal', 0, TOGGLE),
      'march in the frame of the mapped normal instead of the vertex normal',
    ),
    vec4(
      'extra_root_tint_color',
      'uv2Color',
      color('_ExtraRootTintColor', WHITE),
      'tint where the UV2 mask G is low (the roots)',
    ),
    vec4(
      'extra_depth_tint_color',
      'uv2Color',
      color('_ExtraDepthTintColor', WHITE),
      'tint where the UV2 mask B is low (in depth)',
    ),
    f32(
      'view_fade',
      'uv2Color',
      float('_ViewFade', 0, { min: 0, max: 0.5, step: 0.01 }),
      'fades the alpha out where |V.N| falls below it',
    ),
    vec4(
      'color_adjustment_blend',
      'colorAdjustment',
      color('_ColorAdjustmentColorBlend', [1, 1, 1, 0]),
      'color the adjusted pixel blends toward, by a',
    ),
    f32(
      'color_adjustment',
      'colorAdjustment',
      float('_EnableVFXColorAdjustment', 0, TOGGLE),
      'grades the final color and adds a view rim (hgrp-shading-model §1.21)',
    ),
    f32(
      'color_adjustment_brightness',
      'colorAdjustment',
      float('_ColorAdjustmentBrightness', 1, { min: 0.5, max: 1.5, step: 0.01 }),
    ),
    f32(
      'color_adjustment_saturation',
      'colorAdjustment',
      float('_ColorAdjustmentSaturation', 1, { min: 0, max: 2, step: 0.01 }),
    ),
    f32(
      'color_adjustment_contrast',
      'colorAdjustment',
      float('_ColorAdjustmentContrast', 1, { min: 0, max: 2, step: 0.01 }),
    ),
    f32(
      'back_face_normal_flip',
      'surface',
      float('_BackFaceNormalFlip', 0, TOGGLE),
      'Unity enum On = 0 / Off = 1: 0 shades a back face with the reversed normal',
    ),
    f32(
      'disable_rain_effect',
      'surface',
      float('_DisableRainEffectOnMaterial', 0, { min: 0, max: 1, step: 0.01 }),
      'subtracted from the draw weather before its gates: 1 keeps the material dry (lighting/hgrp_weather.wgsl)',
    ),
    {
      name: 'fur_strands',
      type: 'f32',
      subsystem: 'fur',
      params: [],
      pack: packFurStrands,
      comment: '1 = transparent fur (blended coverage); 0 = opaque fur (dithered coverage)',
    },
    f32(
      'fur_flow_base_strength',
      'fur',
      float('_FurFlowBaseStrength', 0.005),
      'uv shift per layer along the direction map',
    ),
    // VFX_CHARACTER_DISSOLVE
    ...CHARACTER_DISSOLVE_FIELDS,
    f32('fur_color_enable', 'fur', float('_FurColorEnable', 0, TOGGLE), 'switches the tip tint'),
    vec4(
      'fur_color',
      'fur',
      color('_FurColor', WHITE),
      'multiplies the base color toward the tips',
    ),
  ],
};

// ---------------------------------------------------------------------------------------
// HGRPVfxParams — HGRP/CharacterNPR_VFX
// ---------------------------------------------------------------------------------------

const DISTURB_U_INTENSITY = float('_DisturbUIntensity1', 0);
const DISTURB_V_INTENSITY = float('_DisturbVIntensity1', 0);
const NEAR_FADE_START = float('_NearCameraFadeDistanceStart', 0.001);
const NEAR_FADE_END = float('_NearCameraFadeDistanceEnd', 10);
const NEAR_FADE_START2 = float('_NearCameraFadeDistanceStart2', 120);
const NEAR_FADE_END2 = float('_NearCameraFadeDistanceEnd2', 100);
const IDENTITY_ROTATION: HGRPVec4 = [1, 0, 0, 1];
const IDENTITY_ST: HGRPVec4 = [1, 1, 0, 0];

// One sampled layer of the effect shader: how its UV is built (UV set weights, scroll speed,
// rotation about the UV centre, tiling/offset) and whether the noise field warps it.
function vfxLayer(
  name: string,
  slot: string,
  speedKey: string,
  weightsKey: string,
  rotateKey: string,
  subsystem: HGRPSubsystemId = 'vfx',
): HGRPUniformField[] {
  return [
    vec4(
      `${name}_uv_speed`,
      subsystem,
      vector(speedKey, ZERO4),
      'xy scroll per second (zw: particle custom data)',
    ),
    vec4(
      `${name}_uv_weights`,
      subsystem,
      vector(weightsKey, [1, 0, 0, 0]),
      'x uv0, y uv1, z polar uv, w screen uv',
    ),
    vec4(
      `${name}_uv_rotate`,
      subsystem,
      vector(rotateKey, IDENTITY_ROTATION),
      '2x2 rotation about the UV centre, rows xy / zw',
    ),
    vec4(`${name}_st`, subsystem, vector(`${slot}_ST`, IDENTITY_ST), 'tiling xy, offset zw'),
  ];
}

export const HGRP_VFX_PARAMS: HGRPParamsStruct = {
  structName: 'HGRPVfxParams',
  uniformVar: 'hgrp_vfx',
  variants: ['CharacterNPR_VFX'],
  header:
    'Uniform block for HGRP/CharacterNPR_VFX (materials/HGRPVfx.wgsl,\n' +
    'its characternpr_vfx fragment). Kept separate from HGRPMaterialParams because the effect\n' +
    'shader shares no parameter vocabulary with the CharacterNPR family — it has no _BaseMap,\n' +
    'no ramp, no rim; instead four sampled layers each carrying their own UV set, scroll, rotation\n' +
    'and tiling, composited under a tint, a fresnel and a soft depth fade.',
  fields: [
    vec4('tint_color', 'vfx', color('_TintColor', WHITE), 'base tint, a = opacity'),
    vec4(
      'blend_tint',
      'vfx',
      color('_BlendTint', WHITE),
      'HDR tint on the blend layer, a scales its coverage',
    ),
    vec4(
      'fresnel_color',
      'vfx',
      color('_FresnelColor', WHITE),
      'rim color, a = how far it replaces the base',
    ),
    ...vfxLayer('main', '_MainTex', '_MainTexUVSpeed', '_MainTexUVWeights', '_MainTexUVRotateMat'),
    ...vfxLayer(
      'blend',
      '_BlendTex',
      '_BlendTexUVSpeed',
      '_BlendTexUVWeights',
      '_BlendTexUVRotateMat',
    ),
    ...vfxLayer('mask', '_MaskTex', '_MaskTexUVSpeed', '_MaskTexUVWeights', '_MaskTexUVRotateMat'),
    ...vfxLayer(
      'disturb',
      '_DisturbTex1',
      '_DisturbUVSpeed1',
      '_DisturbUVWeights1',
      '_DisturbUVRotateMat1',
    ),
    {
      name: 'near_fade',
      type: 'vec4',
      subsystem: 'vfx',
      params: [NEAR_FADE_START, NEAR_FADE_END, NEAR_FADE_START2, NEAR_FADE_END2],
      pack: (material) => [
        readHGRPParam(material, NEAR_FADE_START) as number,
        readHGRPParam(material, NEAR_FADE_END) as number,
        readHGRPParam(material, NEAR_FADE_START2) as number,
        readHGRPParam(material, NEAR_FADE_END2) as number,
      ],
      comment: '_NearCameraFadeDistance Start / End / Start2 / End2 (view depth, metres)',
    },
    {
      name: 'disturb_intensity',
      type: 'vec2',
      subsystem: 'vfx',
      params: [DISTURB_U_INTENSITY, DISTURB_V_INTENSITY],
      pack: (material) => [
        readHGRPParam(material, DISTURB_U_INTENSITY) as number,
        readHGRPParam(material, DISTURB_V_INTENSITY) as number,
      ],
      comment: '_DisturbUIntensity1 / _DisturbVIntensity1',
    },
    f32('tint_intensity', 'vfx', float('_TintColorIntensity', 1), 'HDR multiplier on the tint rgb'),
    f32('tint_alpha', 'vfx', float('_TintColorAlpha', 1)),
    f32(
      'blend_mode',
      'vfx',
      float('_BlendMode', 1),
      '0 alpha (premultiplied), 1 additive: scales the written alpha',
    ),
    f32('use_blend', 'vfx', float('_UseBlend', 0)),
    f32('use_disturb', 'vfx', float('_UseDisturb', 0)),
    f32('use_mask', 'vfx', float('_UseMask', 0)),
    f32('use_fresnel', 'vfx', float('_UseFresnel', 0)),
    f32('use_soft_blend', 'vfx', float('_UseSoftBlend', 0)),
    f32('use_near_fade', 'vfx', float('_UseNearCameraFade', 0)),
    f32('use_main_as_alpha', 'vfx', float('_UseMainTexAsAlpha', 1)),
    f32('use_mask_as_alpha', 'vfx', float('_UseMaskTexAsAlpha', 1)),
    f32('main_use_disturb', 'vfx', float('_MainTexUseDisturb', 1)),
    f32('blend_use_disturb', 'vfx', float('_BlendTexUseDisturb', 0)),
    f32('mask_use_disturb', 'vfx', float('_MaskTexUseDisturb', 0)),
    f32(
      'bi_disturb',
      'vfx',
      float('_Bi_Disturb', 0),
      'noise read as signed (2x - 1) instead of [0, 1]',
    ),
    f32(
      'disturb_is_normal',
      'vfx',
      float('_DisturbTex1Normal', 0),
      'noise texture is a normal map: offset from its (a, g)',
    ),
    f32('fresnel_bias', 'vfx', float('_FresnelBias', 0)),
    f32('fresnel_power', 'vfx', float('_FresnelPower', 1)),
    f32(
      'fresnel_flip',
      'vfx',
      float('_FresnelFlip', 0.001),
      'lerp between 1 - f (edges) and f (facing)',
    ),
    f32('fresnel_affect_opacity', 'vfx', float('_FresnelAffectOpacity', 1)),
    f32(
      'soft_distance',
      'vfx',
      float('_SoftDistance', 0.001),
      'view-depth span of the fade against the scene depth, metres',
    ),
    f32('soft_bias', 'vfx', float('_SoftBias', 0)),
    f32(
      'ignore_post_exposure',
      'vfx',
      float('_IgnorePostExposure', 1),
      'written pre-divided by the exposure, so the post pass leaves it as authored',
    ),
    f32('screen_uv_use_depth', 'vfx', float('_ScreenUVUseDepth', 1)),
    f32(
      'local_pivot_space',
      'vfx',
      float('_LocalPivortSpace', 0),
      "screen uv from the view-space offset to the object's origin",
    ),
    f32('pos_y_as_screen_v', 'vfx', float('_UsePosYAsScreenV', 0)),
    // VFX_CHARACTER_DISSOLVE
    ...CHARACTER_DISSOLVE_FIELDS,
    // The particle stream layout and the vertex color
    f32(
      'in_particle',
      'vfx',
      float('_InParticle', 1),
      'uv1 from TEXCOORD0.zw and custom1 from TEXCOORD1 (the particle stream layout)',
    ),
    f32('disable_vert_color', 'vfx', float('_DisableVertColor', 0)),
    f32('blend_disable_vert_color', 'vfx', float('_BlendDisableVertColor', 0)),
    f32('vert_camera_offset', 'vfx', float('_VertCameraOffset', 0)),
    ...vfxLayer(
      'normal',
      '_NormalMap',
      '_NormalMapUVSpeed',
      '_NormalMapUVWeights',
      '_NormalMapUVRotateMat',
      'vfxNormalMap',
    ),
    f32('normal_scale', 'vfxNormalMap', float('_NormalScale', 1)),
    vec4('emission_color', 'vfxEmission', color('_EmissionColor', WHITE), '[HDR|Gamma]'),
    vec4('emission_st', 'vfxEmission', vector('_EmissionTex_ST', IDENTITY_ST)),
    vec4(
      'offset_dir',
      'vfxVertexOffset',
      vector('_OffsetDir', ZERO4),
      'xyz axis, w custom1.y scale',
    ),
    vec4('offset_speed', 'vfxVertexOffset', vector('_OffsetSpeed', ZERO4)),
    vec4('offset_tex_st', 'vfxVertexOffset', vector('_OffsetTex_ST', IDENTITY_ST)),
    f32('offset_intensity', 'vfxVertexOffset', float('_OffsetIntensity', 0)),
    f32(
      'offset_switch_dir',
      'vfxVertexOffset',
      float('_OffsetSwitchDir', 0),
      '0 object, 1 world, 2 normal',
    ),
    f32('offset_uv_set', 'vfxVertexOffset', float('_OffsetUVSet', 0), '0 uv0, 1 uv1'),
    f32('bi_offset', 'vfxVertexOffset', float('_Bi_Offset', 0)),
    vec4('offset_mask_speed', 'vfxVertexOffsetMask', vector('_OffsetMaskSpeed', ZERO4)),
    vec4('offset_mask_st', 'vfxVertexOffsetMask', vector('_OffsetMaskTex_ST', IDENTITY_ST)),
    f32('offset_mask_power', 'vfxVertexOffsetMask', float('_OffsetMaskPower', 0)),
  ],
};

// ---------------------------------------------------------------------------------------
// HGRPVfxBaseParams — HGRP/Effect/VFXBaseV2
// ---------------------------------------------------------------------------------------

// The roles a sampled layer can take, in the authored role index order (_SampleTexnUse), each
// with the tiling the effect applies to a layer in that role.
const VFXBASE_ROLE_ST = [
  '_DisturbTex1_ST',
  '_DisturbTex2_ST',
  '_WeightTex_ST',
  '_MaskTex_ST',
  '_BlendTex_ST',
  '_DissolveTex_ST',
].map((key) => vector(key, IDENTITY_ST));

const VFXBASE_SLOTS = [0, 1, 2, 3, 4, 5] as const;
type VfxBaseSlot = (typeof VFXBASE_SLOTS)[number];

// The layer count the _SAMPLE_TEXn keywords select: they are cumulative, so the
// highest enabled layer decides it.
function vfxBaseLayerCount(material: HGRPMaterialDescriptor): number {
  let count = 0;
  for (const slot of VFXBASE_SLOTS) {
    if (hgrpPermutationEnables(material.permutation, `sampleTex${slot}`)) {
      count = slot + 1;
    }
  }
  return count;
}

interface VfxBaseLayerRoles {
  weights: number[]; // per role 0..5
  // The layer's band holds one role, and the shader then stores the texel as that
  // role's accumulator instead of adding it under a weight.
  assign: boolean;
}

// The roles layer `slot` of `count` can take: the authored form for `count` layers gives
// layer i the roles i .. 5 - (count - 1 - i), so every later layer keeps a role of its own, and
// never gives layer 0 the second disturb (its disturb offset is read before layer 1 exists).
// A _SampleTexnUseWeightr outside that band is a property the variant does not declare, so it
// reads as 0 whatever the material serialized; a one-role band assigns.
function vfxBaseLayerRoles(material: HGRPMaterialDescriptor, slot: VfxBaseSlot): VfxBaseLayerRoles {
  const count = vfxBaseLayerCount(material);
  const weights = [0, 0, 0, 0, 0, 0];
  if (!hgrpPermutationEnables(material.permutation, `sampleTex${slot}`)) {
    return { weights, assign: false };
  }
  const band: number[] = [];
  for (let role = slot; role <= 5 - (count - 1 - slot); role++) {
    if (!(slot === 0 && role === 1)) {
      band.push(role);
    }
  }
  if (band.length === 1) {
    weights[band[0]] = 1;
    return { weights, assign: true };
  }
  for (const role of band) {
    weights[role] = material.floats[`_SampleTex${slot}UseWeight${role}`] ?? 0;
  }
  return { weights, assign: false };
}

// One sampled layer: its UV (set weights, scroll, rotation, the tiling of the roles it feeds)
// and how its texel enters the role accumulators.
function vfxBaseSampleTexFields(slot: VfxBaseSlot): HGRPUniformField[] {
  const subsystem = `sampleTex${slot}` as const;
  const name = `sample_tex${slot}`;
  const key = `_SampleTex${slot}`;
  const useWeights = VFXBASE_ROLE_ST.map((_, role) => float(`${key}UseWeight${role}`, 0));
  return [
    vec4(
      `${name}_uv_speed`,
      subsystem,
      vector(`${key}UVSpeed`, ZERO4),
      'xy scroll per second, zw per unit of custom1.y',
    ),
    vec4(
      `${name}_uv_weights`,
      subsystem,
      vector(`${key}UVWeights`, [1, 0, 0, 0]),
      'x uv0, y uv1, z polar uv, w screen uv',
    ),
    vec4(
      `${name}_uv_rotate`,
      subsystem,
      vector(`${key}UVRotateMat`, IDENTITY_ROTATION),
      '2x2 rotation about the UV centre, rows xy / zw',
    ),
    {
      name: `${name}_st`,
      type: 'vec4',
      subsystem,
      params: VFXBASE_ROLE_ST,
      pack: (material) => {
        const { weights } = vfxBaseLayerRoles(material, slot);
        const st = [0, 0, 0, 0];
        VFXBASE_ROLE_ST.forEach((param, role) => {
          const value = readHGRPParam(material, param) as HGRPVec4;
          for (let c = 0; c < 4; c++) {
            st[c] += weights[role] * value[c];
          }
        });
        return st;
      },
      comment: 'tiling / offset: the role tilings, weighted as the layer feeds the roles',
    },
    {
      name: `${name}_roles`,
      type: 'vec4',
      subsystem,
      params: useWeights,
      pack: (material) => vfxBaseLayerRoles(material, slot).weights.slice(0, 4),
      comment: 'weight into the disturb1 / disturb2 / weight / mask accumulators',
    },
    {
      name: `${name}_roles_blend`,
      type: 'vec2',
      subsystem,
      params: useWeights,
      pack: (material) => vfxBaseLayerRoles(material, slot).weights.slice(4, 6),
      comment: 'weight into the blend / dissolve accumulators',
    },
    f32(
      `${name}_use_disturb`,
      subsystem,
      float(`${key}UseDisturb`, 0),
      'how far the disturb offset warps the layer',
    ),
    f32(
      `${name}_as_alpha`,
      subsystem,
      float(`_Use${key.slice(1)}AsAlpha`, 1),
      'read as (1, 1, 1, r)',
    ),
    f32(`${name}_mip_bias`, subsystem, float(`${key}MipmapBias`, 0)),
    {
      name: `${name}_assign`,
      type: 'f32',
      subsystem,
      params: useWeights,
      pack: (material) => (vfxBaseLayerRoles(material, slot).assign ? 1 : 0),
      comment: '1: the layer stores its role accumulator instead of adding to it',
    },
  ];
}

const DISTURB_U_INTENSITY2 = float('_DisturbUIntensity2', 0);
const DISTURB_V_INTENSITY2 = float('_DisturbVIntensity2', 0);

// The Houdini VAT's data (houdiniVat), on each shader that plays one
const HOUDINI_VAT_FIELDS = [
  f32('vat_bound_min_x', 'houdiniVat', float('_boundMinX', 0)),
  f32('vat_bound_min_y', 'houdiniVat', float('_boundMinY', 0)),
  f32('vat_bound_min_z', 'houdiniVat', float('_boundMinZ', 0)),
  f32('vat_bound_max_x', 'houdiniVat', float('_boundMaxX', 1)),
  f32('vat_bound_max_y', 'houdiniVat', float('_boundMaxY', 1)),
  f32('vat_bound_max_z', 'houdiniVat', float('_boundMaxZ', 1)),
  f32('vat_frame_count', 'houdiniVat', float('_frameCount', 1)),
  f32(
    'vat_display_frame',
    'houdiniVat',
    float('_displayFrame', 1),
    '1-based, played in whole frames',
  ),
  f32(
    'vat_texture_format',
    'houdiniVat',
    float('_TextureFormat', 0),
    '1: texels are the offsets, 0: fractions of the bounds',
  ),
  f32('vat_max_piece_scale', 'houdiniVatRigid', float('_VATMaxPieceScale', 1)),
  f32('vat_scale_in_pos_a', 'houdiniVatRigid', float('_pScaleInPosA', 0)),
];

const HOUDINI_VAT_PARTICLE_FIELDS = [
  f32('vat_width_scale', 'houdiniVatParticle', float('_widthBaseScale', 0.2)),
  f32('vat_height_scale', 'houdiniVatParticle', float('_heightBaseScale', 0.2)),
  f32('vat_particle_u_scale', 'houdiniVatParticle', float('_particleTexUScale', 1)),
  f32('vat_particle_v_scale', 'houdiniVatParticle', float('_particleTexVScale', 1)),
];

export const HGRP_VFXBASE_PARAMS: HGRPParamsStruct = {
  structName: 'HGRPVfxBaseParams',
  uniformVar: 'hgrp_vfxbase',
  variants: ['VFXBaseV2'],
  header:
    'Uniform block for HGRP/Effect/VFXBaseV2 (materials/HGRPVfxBase.wgsl,\n' +
    'its vfxbasev2 ForwardOnly pass): the main map under a tint, and the sampled layers that\n' +
    'feed the disturb / weight / mask / blend / dissolve roles. The per-layer role weights are\n' +
    "packed as the layer count's shader variant declares them (params.ts vfxBaseLayerRoles).",
  fields: [
    vec4('tint_color', 'vfxBase', color('_TintColor', WHITE), 'base tint, a = opacity'),
    vec4(
      'blend_tint',
      'vfxBase',
      color('_BlendTint', WHITE),
      'HDR tint on the blend role, a scales its coverage',
    ),
    vec4(
      'main_uv_speed',
      'vfxBase',
      vector('_MainTexUVSpeed', ZERO4),
      'xy scroll per second, zw per unit of custom1.x',
    ),
    vec4(
      'main_uv_weights',
      'vfxBase',
      vector('_MainTexUVWeights', [1, 0, 0, 0]),
      'x uv0, y uv1, z polar uv, w screen uv',
    ),
    vec4(
      'main_uv_rotate',
      'vfxBase',
      vector('_MainTexUVRotateMat', IDENTITY_ROTATION),
      '2x2 rotation about the UV centre, rows xy / zw',
    ),
    vec4('main_st', 'vfxBase', vector('_MainTex_ST', IDENTITY_ST), 'tiling xy, offset zw'),
    {
      name: 'disturb_intensity',
      type: 'vec4',
      subsystem: 'vfxBaseDisturb',
      params: [
        DISTURB_U_INTENSITY,
        DISTURB_V_INTENSITY,
        DISTURB_U_INTENSITY2,
        DISTURB_V_INTENSITY2,
      ],
      pack: (material) => [
        readHGRPParam(material, DISTURB_U_INTENSITY) as number,
        readHGRPParam(material, DISTURB_V_INTENSITY) as number,
        readHGRPParam(material, DISTURB_U_INTENSITY2) as number,
        readHGRPParam(material, DISTURB_V_INTENSITY2) as number,
      ],
      comment: '_DisturbUIntensity1 / V1 / U2 / V2',
    },
    {
      name: 'disturb_gates',
      type: 'vec4',
      subsystem: 'vfxBaseDisturb',
      params: [
        float('_SampleTex0UseWeight0', 0),
        float('_SampleTex1UseWeight1', 0),
        float('_SampleTex1UseWeight2', 0),
        float('_SampleTex2UseWeight2', 0),
      ],
      pack: (material) =>
        (
          [
            [0, 0],
            [1, 1],
            [1, 2],
            [2, 2],
          ] as const
        ).map(([slot, role]) =>
          hgrpPermutationEnables(material.permutation, `sampleTex${slot}`)
            ? (material.floats[`_SampleTex${slot}UseWeight${role}`] ?? 0)
            : 0,
        ),
      comment:
        'layer 0 disturbs, layer 1 disturbs, layers 1 / 2 weight the disturb: the properties as ' +
        'serialized (a one-role layer still reads them)',
    },
    vec4(
      'dissolve_emissive_color',
      'vfxBaseDissolve',
      color('_DissolveEmissiveColor', ZERO4),
      'HDR color of the dissolve edge',
    ),
    {
      name: 'near_fade',
      type: 'vec4',
      subsystem: 'vfxBaseNearFade',
      params: [NEAR_FADE_START, NEAR_FADE_END, NEAR_FADE_START2, NEAR_FADE_END2],
      pack: (material) => [
        readHGRPParam(material, NEAR_FADE_START) as number,
        readHGRPParam(material, NEAR_FADE_END) as number,
        readHGRPParam(material, NEAR_FADE_START2) as number,
        readHGRPParam(material, NEAR_FADE_END2) as number,
      ],
      comment: '_NearCameraFadeDistance Start / End / Start2 / End2 (view depth, metres)',
    },
    f32(
      'tint_intensity',
      'vfxBase',
      float('_TintColorIntensity', 1),
      'HDR multiplier on the tint rgb',
    ),
    f32('tint_alpha', 'vfxBase', float('_TintColorAlpha', 1)),
    f32(
      'blend_mode',
      'vfxBase',
      float('_BlendMode', 1),
      '0 alpha (premultiplied), 1 additive, 2 multiply',
    ),
    f32('disable_vert_color', 'vfxBase', float('_DisableVertColor', 0)),
    f32(
      'in_particle',
      'vfxBase',
      float('_InParticle', 1),
      'uv1 from TEXCOORD0.zw and custom1 from TEXCOORD1 (the particle stream layout)',
    ),
    f32('use_main_as_alpha', 'vfxBase', float('_UseMainTexAsAlpha', 1)),
    f32('main_use_disturb', 'vfxBase', float('_MainTexUseDisturb', 1)),
    f32('main_mip_bias', 'vfxBase', float('_MainTexMipmapBias', 0)),
    f32('use_mask', 'vfxBase', float('_UseMask', 0)),
    f32('use_weight_tex', 'vfxBase', float('_UseWeightTex', 0)),
    f32('weight_tex_intensity', 'vfxBase', float('_WeightTexIntensity', 1)),
    f32('exp_threshold', 'vfxBase', float('_ExpThreshold', 1)),
    f32('exp_intensity', 'vfxBase', float('_ExpIntensity', 0)),
    f32(
      'ignore_post_exposure',
      'vfxBase',
      float('_IgnorePostExposure', 1),
      'written pre-divided by the exposure, so the post pass leaves it as authored',
    ),
    f32(
      'vert_camera_offset',
      'vfxBase',
      float('_VertCameraOffset', 0),
      'pull toward the camera, metres (capped at the distance past 1 m)',
    ),
    f32('use_disturb', 'vfxBaseDisturb', float('_UseDisturb', 0)),
    f32('use_disturb2', 'vfxBaseDisturb', float('_UseDisturb2', 0)),
    f32(
      'use_particle_disturb',
      'vfxBaseDisturb',
      float('_UseParticleDisturb', 0),
      'scale the disturb offset by custom1.w',
    ),
    f32(
      'bi_disturb',
      'vfxBaseDisturb',
      float('_Bi_Disturb', 0),
      'noise read as signed (2x - 1) instead of [0, 1]',
    ),
    f32(
      'disturb_tex1_normal',
      'vfxBaseDisturb',
      float('_DisturbTex1Normal', 0),
      'disturb layer is a normal map: offset from its (a, g)',
    ),
    f32('disturb_tex2_normal', 'vfxBaseDisturb', float('_DisturbTex2Normal', 0)),
    f32(
      'disturb_use_weight',
      'vfxBaseDisturb',
      float('_DisturbUseWeight', 1),
      'the weight role scales the disturb offset',
    ),
    f32('use_dissolve', 'vfxBaseDissolve', float('_UseDissolve', 0)),
    f32('dissolve_edge_sharp', 'vfxBaseDissolve', float('_DissolveEdgeSharp', 1)),
    f32(
      'dissolve_schedule_offset',
      'vfxBaseDissolve',
      float('_DissolveScheduleOffset', 0),
      'dissolve progress, added to custom1.z',
    ),
    f32('dissolve_emissive_edge', 'vfxBaseDissolve', float('_DissolveEmissiveEdge', 0)),
    f32(
      'dissolve_use_weight',
      'vfxBaseDissolve',
      float('_DissolveUseWeight', 0),
      'the weight role scales the dissolve progress',
    ),
    f32('use_near_fade', 'vfxBaseNearFade', float('_UseNearCameraFade', 0)),
    f32(
      'soft_distance',
      'softBlend',
      float('_SoftDistance', 0.001),
      'view-depth span of the fade against the scene depth, metres',
    ),
    f32('soft_bias', 'softBlend', float('_SoftBias', 0)),
    vec4(
      'edge_color',
      'edgeColor',
      color('_EdgeColor', WHITE),
      'HDR band colour, a = its strength',
    ),
    f32(
      'edge_distance',
      'edgeColor',
      float('_EdgeDistance', 0.001),
      'band = edge_distance / view-depth gap − edge_distance_offset, metres',
    ),
    f32('edge_distance_offset', 'edgeColor', float('_EdgeDistanceOffset', 0.001)),
    f32('edge_color_mode', 'edgeColor', float('_EdgeColorMode', 0), '0 multiply, 1 additive'),
    vec4(
      'fresnel_color',
      'fresnel',
      color('_FresnelColor', WHITE),
      'HDR rim color, a = how far it replaces the color',
    ),
    f32('fresnel_bias', 'fresnel', float('_FresnelBias', 0)),
    f32('fresnel_power', 'fresnel', float('_FresnelPower', 1)),
    f32(
      'fresnel_flip',
      'fresnel',
      float('_FresnelFlip', 0.001),
      'lerp between 1 - f (edges) and f (facing)',
    ),
    f32('fresnel_affect_opacity', 'fresnel', float('_FresnelAffectOpacity', 1)),
    f32('screen_uv_use_depth', 'screenUv', float('_ScreenUVUseDepth', 1)),
    f32(
      'local_pivot_space',
      'screenUv',
      float('_LocalPivortSpace', 0),
      "screen uv from the view-space offset to the object's origin",
    ),
    f32('pos_y_as_screen_v', 'screenUv', float('_UsePosYAsScreenV', 0)),
    vec4(
      'offset_dir',
      'vertexOffset',
      vector('_OffsetDir', ZERO4),
      'xyz push axis, w push per unit of custom1.y',
    ),
    vec4(
      'offset_speed',
      'vertexOffset',
      vector('_OffsetSpeed', ZERO4),
      'xy scroll per second, zw per unit of custom1.y',
    ),
    vec4('offset_tex_st', 'vertexOffset', vector('_OffsetTex_ST', IDENTITY_ST)),
    f32(
      'offset_switch_dir',
      'vertexOffset',
      float('_OffsetSwitchDir', 0),
      '0 object axis, 1 world axis, 2 normal',
    ),
    f32('offset_intensity', 'vertexOffset', float('_OffsetIntensity', 0)),
    f32('bi_offset', 'vertexOffset', float('_Bi_Offset', 0)),
    f32('offset_uv_set', 'vertexOffset', float('_OffsetUVSet', 0), '0 uv0, 1 uv1'),
    f32(
      'offset_vertex_alpha_weight',
      'vertexOffset',
      float('_UseVertexColorAlphaAsVertOffsetWeight', 0),
    ),
    vec4('offset_mask_speed', 'vertexOffsetMask', vector('_OffsetMaskSpeed', ZERO4)),
    vec4('offset_mask_st', 'vertexOffsetMask', vector('_OffsetMaskTex_ST', IDENTITY_ST)),
    f32('offset_mask_power', 'vertexOffsetMask', float('_OffsetMaskPower', 0)),
    ...HOUDINI_VAT_FIELDS,
    ...HOUDINI_VAT_PARTICLE_FIELDS,
    f32('is_scene_effect', 'vfxBase', float('_IsSceneEffect', 0)),
    vec4('vfx_params1', 'vfxBase', vector('_VFXParams1', [1, 1, 1, 1])),
    f32('fog_intensity', 'vfxFog', float('_FogIntensity', 1)),
    f32('fog_fade_out_distance', 'vfxFog', float('_FogIntensityFadeOutDistance', 2000)),
    f32('rotate_normal_to_up', 'vfxLighting', float('_RotateNormalToWorldUp', 1)),
    f32('subsurface_intensity', 'vfxLighting', float('_SubsurfaceIntensity', 0)),
    f32('env_light_strength', 'vfxLighting', float('_EnvLightStrength', 0)),
    vec4('bright_color', 'vfxBright', color('_BrightColor', WHITE)),
    vec4('scan_fill_color', 'vfxBright', color('_ScanFillColor', WHITE)),
    vec4('bright_center', 'vfxBright', vector('_BrightCenter', ZERO4)),
    f32('bright_type', 'vfxBright', float('_BrightType', 0), '0 Spot, 1 ScanLine, 2 Sector'),
    f32('scan_line_schedule', 'vfxBright', float('_ScanLineSchedule', 0)),
    f32('scan_line_width', 'vfxBright', float('_ScanLineWidth', 0)),
    f32('bright_use_vert_color', 'vfxBright', float('_BrightUseVertColor', 0)),
    f32('sector_angle', 'vfxBright', float('_SectorAngle', 0)),
    f32('sector_radius', 'vfxBright', float('_SectorRadius', 2)),
    f32('sector_center_radius', 'vfxBright', float('_SectorCenterRadius', 2)),
    f32('bright_distort_scale', 'vfxBright', float('_DistortScale', 5)),
    f32('bright_distort_speed', 'vfxBright', float('_DistortSpeed', 1)),
    f32('bright_distort_intensity', 'vfxBright', float('_DistortIntensity', 0)),
    f32('bright_distort_alpha', 'vfxBright', float('_DistortAlpha', 1)),
    f32('bright_distort_on_edge', 'vfxBright', float('_DistortOnEdge', 0)),
    ...VFXBASE_SLOTS.flatMap(vfxBaseSampleTexFields),
  ],
};

// The near-camera fade the effect shaders share (core/hgrp_vfx_common.wgsl hgrp_vfx_near_fade).
function nearFadeField(subsystem: HGRPSubsystemId): HGRPUniformField {
  return {
    name: 'near_fade',
    type: 'vec4',
    subsystem,
    params: [NEAR_FADE_START, NEAR_FADE_END, NEAR_FADE_START2, NEAR_FADE_END2],
    pack: (material) => [
      readHGRPParam(material, NEAR_FADE_START) as number,
      readHGRPParam(material, NEAR_FADE_END) as number,
      readHGRPParam(material, NEAR_FADE_START2) as number,
      readHGRPParam(material, NEAR_FADE_END2) as number,
    ],
    comment: '_NearCameraFadeDistance Start / End / Start2 / End2 (view depth, metres)',
  };
}

// A UV rotation the material states in degrees, packed as the matrix hgrp_vfx_rotate applies:
// rot(p) = (p.x·c + p.y·s, −p.x·s + p.y·c) about the UV centre.
function rotationField(name: string, subsystem: HGRPSubsystemId, key: string): HGRPUniformField {
  const degrees = float(key, 0);
  return {
    name,
    type: 'vec4',
    subsystem,
    params: [degrees],
    pack: (material) => {
      const radians = ((readHGRPParam(material, degrees) as number) * Math.PI) / 180;
      const c = Math.cos(radians);
      const s = Math.sin(radians);
      return [c, -s, s, c];
    },
    comment: `${key} (degrees) as a 2x2 rotation about the UV centre, rows xy / zw`,
  };
}

// ---------------------------------------------------------------------------------------
// HGRPVfxIceParams — HGRP/Effect/VFXIce
// ---------------------------------------------------------------------------------------

export const HGRP_VFXICE_PARAMS: HGRPParamsStruct = {
  structName: 'HGRPVfxIceParams',
  uniformVar: 'hgrp_vfxice',
  variants: ['VFXIce'],
  header:
    'Uniform block for HGRP/Effect/VFXIce (materials/HGRPVfxIce.wgsl,\n' +
    "its vfxice ForwardOnly pass): the main map under a tint, the NRE map's rim normal and\n" +
    'emissive mask, the parallax repaint and the alpha dissolve.',
  fields: [
    vec4('tint_color', 'vfxIce', color('_TintColor', WHITE), 'HDR tint; a is not read'),
    vec4(
      'tiling_offset',
      'vfxIce',
      vector('_TilingOffset', IDENTITY_ST),
      'main / NRE tiling xy, offset zw',
    ),
    vec4('emissive_color', 'vfxIce', color('_EmmissiveColor', WHITE), 'HDR, × NRE.w'),
    vec4(
      'dissolve_dir',
      'vfxIce',
      vector('_DissolveDir', ZERO4),
      'object-space gradient axis of the dissolve',
    ),
    f32('tint_alpha', 'vfxIce', float('_TintColorAlpha', 1)),
    f32('normal_scale', 'vfxIce', float('_NormalScale', 1), 'lerp from the flat normal'),
    f32('uv_set', 'vfxIce', float('_UVSet', 0), '0 uv0, 1 object x / world y'),
    f32('ignore_post_exposure', 'vfxIce', float('_IgnorePostExposure', 0)),
    f32('use_dissolve', 'vfxIce', float('_UseDissolve', 0)),
    f32('dissolve_schedule_offset', 'vfxIce', float('_DissolveScheduleOffset', 0)),
    vec4('parallax_color', 'iceParallax', color('_ParallaxColor', BLACK_OPAQUE), 'HDR'),
    vec4('parallax_st', 'iceParallax', vector('_ParallaxTex_ST', IDENTITY_ST)),
    f32('parallax_march_num', 'iceParallax', float('_ParallaxMarchNum', 3), 'steps, at most 20'),
    f32('parallax_scale', 'iceParallax', float('_ParallaxScale', 1)),
    vec4(
      'fresnel_color',
      'iceFresnel',
      color('_FresnelColor', WHITE),
      'HDR rim color, a = how far it replaces the color',
    ),
    f32('fresnel_bias', 'iceFresnel', float('_FresnelBias', 0)),
    f32('fresnel_power', 'iceFresnel', float('_FresnelPower', 1)),
    f32('fresnel_flip', 'iceFresnel', float('_FresnelFlip', 0.001)),
    f32('fresnel_affect_opacity', 'iceFresnel', float('_FresnelAffectOpacity', 1)),
    vec4('dissolve_st', 'iceDissolveTex', vector('_DissolveTex_ST', IDENTITY_ST)),
    ...HOUDINI_VAT_FIELDS,
  ],
};

// ---------------------------------------------------------------------------------------
// HGRPVfxRefractParams — HGRP/Effect/VFXRefract
// ---------------------------------------------------------------------------------------

export const HGRP_VFXREFRACT_PARAMS: HGRPParamsStruct = {
  structName: 'HGRPVfxRefractParams',
  uniformVar: 'hgrp_vfxrefract',
  variants: ['VFXRefract'],
  header:
    'Uniform block for HGRP/Effect/VFXRefract (materials/HGRPVfxRefract.wgsl,\n' +
    'its vfxrefract Distortion pass): the refraction offset, and the mask / blend /\n' +
    'dissolve layers and chromatic split that shape the re-read scene color.',
  fields: [
    vec4(
      'refract_uv_speed',
      'vfxRefract',
      vector('_RefractUVSpeed', ZERO4),
      'xy scroll per second, zw per unit of custom1.x',
    ),
    rotationField('refract_uv_rotate', 'vfxRefract', '_RefractTexUVRotate'),
    vec4('refract_st', 'vfxRefract', vector('_RefractTex_ST', IDENTITY_ST)),
    vec4('refract_dir', 'vfxRefract', vector('_RefractDir', [1, 1, 0, 0]), 'xy screen direction'),
    nearFadeField('vfxRefract'),
    f32('intensity', 'vfxRefract', float('_Intensity', 1)),
    f32('tint_alpha', 'vfxRefract', float('_TintColorAlpha', 1)),
    f32('bi_refract', 'vfxRefract', float('_Bi_Refract', 0), 'the map read as signed (2x − 1)'),
    f32(
      'refract_is_normal',
      'vfxRefract',
      float('_RefractIsNormal', 1),
      'offset from the map as a normal (a, g) rather than along refract_dir',
    ),
    f32(
      'use_main_as_mask',
      'vfxRefract',
      float('_UseMainTexAsMask', 0),
      'the refraction strength also scales the chromatic split',
    ),
    f32('use_near_fade', 'vfxRefract', float('_UseNearCameraFade', 0)),
    f32('dissolve_affect_blend', 'vfxRefract', float('_DissolveAffectBlend', 0)),
    vec4(
      'mask_uv_speed',
      'refractMask',
      vector('_MaskTexUVSpeed', ZERO4),
      'xy scroll per second, zw per unit of custom1.y',
    ),
    rotationField('mask_uv_rotate', 'refractMask', '_MaskTexUVRotate'),
    vec4('mask_st', 'refractMask', vector('_MaskTex_ST', IDENTITY_ST)),
    f32('mask_as_alpha', 'refractMask', float('_UseMaskTexAsAlpha', 1)),
    f32('mask_use_refract', 'refractMask', float('_MaskTexUseRefract', 0)),
    vec4(
      'blend_uv_speed',
      'refractBlend',
      vector('_BlendTexUVSpeed', ZERO4),
      'xy scroll per second, zw per unit of custom1.y',
    ),
    rotationField('blend_uv_rotate', 'refractBlend', '_BlendTexUVRotate'),
    vec4('blend_st', 'refractBlend', vector('_BlendTex_ST', IDENTITY_ST)),
    vec4('blend_color', 'refractBlend', color('_BlendColor', WHITE), 'HDR, a = how far it applies'),
    f32('blend_as_alpha', 'refractBlend', float('_UseBlendTexAsAlpha', 1)),
    f32('blend_use_refract', 'refractBlend', float('_BlendTexUseRefract', 0)),
    vec4(
      'dissolve_uv_speed',
      'refractDissolve',
      vector('_DissolveUVSpeed', ZERO4),
      'xy scroll per second',
    ),
    rotationField('dissolve_uv_rotate', 'refractDissolve', '_DissolveUVRotate'),
    vec4('dissolve_st', 'refractDissolve', vector('_DissolveTex_ST', IDENTITY_ST)),
    f32('dissolve_schedule_offset', 'refractDissolve', float('_DissolveScheduleOffset', 0)),
    f32('dissolve_edge_sharp', 'refractDissolve', float('_DissolveEdgeSharp', 1)),
    vec4('rb_offset', 'refractRbOffset', vector('_RBOffset', ZERO4), 'xy split offset, in 0.01 uv'),
    vec4('rb_main_mask', 'refractRbOffset', color('_RBMainColorMask', [1, 0, 0, 1])),
    vec4('rb_offset_mask', 'refractRbOffset', color('_RBOffsetColorMask', [0, 1, 1, 1])),
    f32('rb_intensity', 'refractRbOffset', float('_RBIntensity', 1)),
    f32('g_offset', 'refractRgbOffset', float('_GOffset', -1), 'second read at d × g_offset'),
    vec4('rb_offset1_mask', 'refractRgbOffset', color('_RBOffset1ColorMask', [0, 1, 0, 1])),
    vec4('rb_offset2_mask', 'refractRgbOffset', color('_RBOffset2ColorMask', [0, 0, 1, 1])),
    f32('soft_distance', 'refractSoftBlend', float('_SoftDistance', 0.001)),
    f32('refract_switch_uv', 'refractPolarUv', float('_RefractSwitchUV', 0), '0 uv0, 2 polar'),
    f32('mask_switch_uv', 'refractPolarUv', float('_MaskSwitchUV', 0), '0 uv0, 2 polar'),
    f32('blend_switch_uv', 'refractPolarUv', float('_BlendSwitchUV', 0), '0 uv0, 2 polar'),
    f32(
      'saturation',
      'refractSaturation',
      float('_SaturationValue', 1),
      '0 the luma, 1 the color as read',
    ),
    vec4('color_ramp_st', 'refractSaturation', vector('_ColorRamp_ST', IDENTITY_ST)),
    f32('color_intensity', 'refractSaturation', float('_ColorIntensity', 1), 'ramp multiplier'),
    f32(
      'color_blend_intensity',
      'refractSaturation',
      float('_ColorBlendIntensity', 0),
      'how far the color moves to the ramp',
    ),
    f32('fresnel_bias', 'refractFresnelMask', float('_FresnelBias', 0)),
    f32('fresnel_power', 'refractFresnelMask', float('_FresnelPower', 1)),
    f32('fresnel_flip', 'refractFresnelMask', float('_FresnelFlip', 1)),
  ],
};

// ---------------------------------------------------------------------------------------
// HGRPVfxRadialBlurParams — HGRP/Effect/VFXRadialBlur
// ---------------------------------------------------------------------------------------

export const HGRP_VFXRADIALBLUR_PARAMS: HGRPParamsStruct = {
  structName: 'HGRPVfxRadialBlurParams',
  uniformVar: 'hgrp_vfxradialblur',
  variants: ['VFXRadialBlur'],
  header:
    'Uniform block for HGRP/Effect/VFXRadialBlur (materials/HGRPVfxRadialBlur.wgsl,\n' +
    'its vfxradialblur Distortion pass): the zoom blur toward the projected centre\n' +
    'and its mask.',
  fields: [
    vec4(
      'canter_offset',
      'vfxRadialBlur',
      vector('_CanterOffset', ZERO4),
      'xy screen-uv shift of the centre',
    ),
    nearFadeField('vfxRadialBlur'),
    f32('tint_alpha', 'vfxRadialBlur', float('_TintColorAlpha', 1)),
    f32(
      'in_particle',
      'vfxRadialBlur',
      float('_InParticle', 1),
      'centre from TEXCOORD1.xyz (the particle centre stream) instead of the object origin',
    ),
    f32('intensity', 'vfxRadialBlur', float('_RadialBlurIntensity', 0.1)),
    f32('power', 'vfxRadialBlur', float('_Power', 1)),
    f32(
      'with_screen_depth',
      'vfxRadialBlur',
      float('_RadialBlurWithScreenDepth', 0),
      'divide the power by the centre view depth past the near plane',
    ),
    f32('use_near_fade', 'vfxRadialBlur', float('_UseNearCameraFade', 0)),
    vec4(
      'mask_uv_speed',
      'radialBlurMask',
      vector('_MaskTexUVSpeed', ZERO4),
      'xy per second, zw per unit of TEXCOORD1.w',
    ),
    rotationField('mask_uv_rotate', 'radialBlurMask', '_MaskTexUVRotate'),
    vec4('mask_st', 'radialBlurMask', vector('_MaskTex_ST', IDENTITY_ST)),
    f32('mask_as_alpha', 'radialBlurMask', float('_UseMaskTexAsAlpha', 1)),
    f32('mask_switch_uv', 'radialBlurPolarUv', float('_MaskSwitchUV', 0), '0 uv0, 2 polar'),
    f32('soft_distance', 'radialBlurSoftBlend', float('_SoftDistance', 0.001)),
  ],
};

// ---------------------------------------------------------------------------------------
// HGRPVfxDitherAlphaParams — HGRP/Effect/VFXDitherAlpha
// ---------------------------------------------------------------------------------------

// A layer's UV inputs as the effect shaders state them: the weights of the two UV sets, the
// scroll (xy per second, zw per unit of a custom-data channel), the rotation matrix and the
// tiling. The material carries the rotation as a matrix (`_<layer>UVRotateMat`).
function effectLayerFields(
  prefix: string,
  subsystem: HGRPSubsystemId,
  keys: { weights: string; speed: string; rotate: string; st: string },
): HGRPUniformField[] {
  return [
    vec4(`${prefix}_uv_weights`, subsystem, vector(keys.weights, [1, 0, 0, 0]), 'x uv0, y uv1'),
    vec4(
      `${prefix}_uv_speed`,
      subsystem,
      vector(keys.speed, ZERO4),
      'xy scroll per second, zw per unit of custom data',
    ),
    vec4(`${prefix}_uv_rotate`, subsystem, vector(keys.rotate, [1, 0, 0, 1]), 'rows xy / zw'),
    vec4(`${prefix}_st`, subsystem, vector(keys.st, IDENTITY_ST)),
  ];
}

export const HGRP_VFXDITHERALPHA_PARAMS: HGRPParamsStruct = {
  structName: 'HGRPVfxDitherAlphaParams',
  uniformVar: 'hgrp_vfxditheralpha',
  variants: ['VFXDitherAlpha', 'VFXDitherAlphaNoLighting'],
  header:
    'Uniform block for HGRP/Effect/VFXDitherAlpha (materials/HGRPVfxDitherAlpha.wgsl,\n' +
    'its vfxditheralpha DepthOnly and HGBuffer passes): the tinted main map, the\n' +
    'dithered alpha cut, the surface the Default Lit model shades, the normal, disturb, mask,\n' +
    'dissolve and second main maps, the vertex push. VFXDitherAlphaNoLighting\n' +
    '(materials/HGRPVfxDitherAlphaNoLighting.wgsl) reads the same block unlit.',
  fields: [
    vec4('tint_color', 'vfxDitherAlpha', color('_TintColor', WHITE)),
    ...effectLayerFields('main', 'vfxDitherAlpha', {
      weights: '_MainTexUVWeights',
      speed: '_MainTexUVSpeed',
      rotate: '_MainTexUVRotateMat',
      st: '_MainTex_ST',
    }),
    nearFadeField('vfxDitherAlpha'),
    f32(
      'in_particle',
      'vfxDitherAlpha',
      float('_InParticle', 0),
      'uv1 from TEXCOORD0.zw, custom1 from TEXCOORD1',
    ),
    f32('disable_vert_color', 'vfxDitherAlpha', float('_DisableVertColor', 0)),
    f32('tint_intensity', 'vfxDitherAlpha', float('_TintColorIntensity', 1)),
    f32('tint_alpha', 'vfxDitherAlpha', float('_TintColorAlpha', 1)),
    f32(
      'main_as_alpha',
      'vfxDitherAlpha',
      float('_UseMainTexAsAlpha', 0),
      'alpha from the main map red',
    ),
    f32('use_near_fade', 'vfxDitherAlpha', float('_UseNearCameraFade', 0)),
    f32('ignore_post_exposure', 'vfxDitherAlpha', float('_IgnorePostExposure', 0)),
    f32('use_lighting', 'vfxDitherAlpha', float('_UseLighting', 0), '1 lit albedo, 0 emission'),
    f32('metallic', 'vfxDitherAlpha', float('_Metallic', 0)),
    f32('roughness', 'vfxDitherAlpha', float('_Roughness', 1), 'perceptual'),
    f32('dither_exp', 'vfxDitherAlpha', float('_DitherAlphaExp', 1)),
    f32('dither_mode', 'vfxDitherAlpha', float('_DitherAlphaMode', 0)),
    f32('dither_edge', 'vfxDitherAlpha', float('_DitherAlphaEdge', 0.04), 'mode 1 only'),
    f32('dither_tiling', 'vfxDitherAlpha', float('_DitherTilling', 1)),
    ...effectLayerFields('normal', 'ditherNormalMap', {
      weights: '_NormalMapUVWeights',
      speed: '_NormalMapUVSpeed',
      rotate: '_NormalMapUVRotateMat',
      st: '_NormalMap_ST',
    }),
    f32('normal_scale', 'ditherNormalMap', float('_NormalScale', 1)),
    ...effectLayerFields('disturb', 'ditherDisturb', {
      weights: '_DisturbUVWeights1',
      speed: '_DisturbUVSpeed1',
      rotate: '_DisturbUVRotateMat1',
      st: '_DisturbTex1_ST',
    }),
    f32('bi_disturb', 'ditherDisturb', float('_Bi_Disturb', 0), 'the map read as signed'),
    f32(
      'disturb_normal',
      'ditherDisturb',
      float('_DisturbTex1Normal', 0),
      'offset from the AG pair',
    ),
    f32('disturb_u', 'ditherDisturb', float('_DisturbUIntensity1', 0)),
    f32('disturb_v', 'ditherDisturb', float('_DisturbVIntensity1', 0)),
    f32('main_use_disturb', 'ditherDisturb', float('_MainTexUseDisturb', 1)),
    ...effectLayerFields('mask', 'ditherMask', {
      weights: '_MaskTexUVWeights',
      speed: '_MaskTexUVSpeed',
      rotate: '_MaskTexUVRotateMat',
      st: '_MaskTex_ST',
    }),
    f32('mask_as_alpha', 'ditherMask', float('_UseMaskTexAsAlpha', 1), 'alpha from the mask red'),
    f32('mask_use_disturb', 'ditherMask', float('_MaskTexUseDisturb', 1)),
    ...effectLayerFields('dissolve', 'ditherDissolve', {
      weights: '_DissolveUVWeights',
      speed: '_DissolveUVSpeed',
      rotate: '_DissolveUVRotateMat',
      st: '_DissolveTex_ST',
    }),
    vec4(
      'dissolve_emissive_color',
      'ditherDissolve',
      color('_DissolveEmissiveColor', ZERO4),
      'HDR color of the dissolve edge',
    ),
    f32('dissolve_use_disturb', 'ditherDissolve', float('_DissolveTexUseDisturb', 1)),
    f32(
      'dissolve_schedule_offset',
      'ditherDissolve',
      float('_DissolveScheduleOffset', 0),
      'dissolve progress, added to custom1.z',
    ),
    f32('dissolve_edge_sharp', 'ditherDissolve', float('_DissolveEdgeSharp', 1)),
    f32('dissolve_emissive_edge', 'ditherDissolve', float('_DissolveEmissiveEdge', 0)),
    ...effectLayerFields('main2', 'ditherMain2', {
      weights: '_MainTex2UVWeights',
      speed: '_MainTex2UVSpeed',
      rotate: '_MainTex2UVRotateMat',
      st: '_MainTex2_ST',
    }),
    vec4('main2_color', 'ditherMain2', color('_MainTex2Color', WHITE)),
    f32('main2_as_alpha', 'ditherMain2', float('_UseMainTex2AsAlpha', 1), 'the layer reads white'),
    f32('main2_use_disturb', 'ditherMain2', float('_MainTex2UseDisturb', 1)),
    f32('main2_blend_mode', 'ditherMain2', float('_MainTex2BlendMode', 0), '0 multiply, 1 add'),
    vec4(
      'offset_dir',
      'ditherVertexOffset',
      vector('_OffsetDir', ZERO4),
      'xyz the axis, w the push per unit of custom1.y',
    ),
    vec4(
      'offset_speed',
      'ditherVertexOffset',
      vector('_OffsetSpeed', ZERO4),
      'xy per second, zw per unit of custom1.y',
    ),
    vec4('offset_tex_st', 'ditherVertexOffset', vector('_OffsetTex_ST', IDENTITY_ST)),
    f32('offset_intensity', 'ditherVertexOffset', float('_OffsetIntensity', 0)),
    f32(
      'offset_switch_dir',
      'ditherVertexOffset',
      float('_OffsetSwitchDir', 0),
      '0 object axis, 1 world axis, 2 normal',
    ),
    f32('offset_uv_set', 'ditherVertexOffset', float('_OffsetUVSet', 0), '0 uv0, 1 uv1'),
    f32('bi_offset', 'ditherVertexOffset', float('_Bi_Offset', 0), 'the map read as signed'),
    vec4('offset_mask_speed', 'ditherVertexOffsetMask', vector('_OffsetMaskSpeed', ZERO4)),
    vec4('offset_mask_st', 'ditherVertexOffsetMask', vector('_OffsetMaskTex_ST', IDENTITY_ST)),
    f32('offset_mask_power', 'ditherVertexOffsetMask', float('_OffsetMaskPower', 0)),
    vec4(
      'fresnel_color',
      'fresnel',
      color('_FresnelColor', WHITE),
      'HDR rim color, a = how far it replaces the color',
    ),
    f32('fresnel_bias', 'fresnel', float('_FresnelBias', 0)),
    f32('fresnel_power', 'fresnel', float('_FresnelPower', 1)),
    f32(
      'fresnel_flip',
      'fresnel',
      float('_FresnelFlip', 0.001),
      'lerp between 1 - f (edges) and f (facing)',
    ),
    f32('fresnel_affect_opacity', 'fresnel', float('_FresnelAffectOpacity', 1)),
    vec4('subsurface_color', 'ditherSubsurface', color('_SubsurfaceColor', WHITE)),
    f32('subsurface_indirect', 'ditherSubsurface', float('_SubsurfaceIndirect', 1)),
    f32('subsurface_hue', 'ditherSubsurface', float('_SubsurfaceHue', 1)),
    f32('subsurface_saturation', 'ditherSubsurface', float('_SubsurfaceSaturation', 1)),
    f32('subsurface_value', 'ditherSubsurface', float('_SubsurfaceValue', 1)),
    vec4(
      'sequence_frame_size',
      'ditherSequenceFrameNormal',
      vector('_SequenceFrameSize', [1, 1, 0, 0]),
    ),
    f32('playback_speed', 'ditherSequenceFrameNormal', float('_PlaybackSpeed', 0)),
    f32('frame_normal_scale', 'ditherSequenceFrameNormal', float('_FrameNormalScale', 1)),
  ],
};

// ---------------------------------------------------------------------------------------
// HGRPLitEffectParams — HGRP/LitEffect
// ---------------------------------------------------------------------------------------

export const HGRP_LITEFFECT_PARAMS: HGRPParamsStruct = {
  structName: 'HGRPLitEffectParams',
  uniformVar: 'hgrp_liteffect',
  variants: ['LitEffect'],
  header:
    'Uniform block for HGRP/LitEffect (materials/HGRPLitEffect.wgsl,\n' +
    'its liteffect HGBuffer pass): the metallic-roughness surface, the emissive map, the parallax\n' +
    'interior layer and the scan dissolve.',
  fields: [
    vec4('base_color', 'litEffect', color('_BaseColor', WHITE)),
    vec4('base_st', 'litEffect', vector('_BaseColorMap_ST', IDENTITY_ST)),
    vec4('normal_st', 'litEffect', vector('_NormalMap_ST', IDENTITY_ST), 'also the MRO map'),
    f32('normal_scale', 'litEffect', float('_NormalScale', 1)),
    f32('roughness_min', 'litEffect', float('_RoughnessMin', 0)),
    f32('roughness_max', 'litEffect', float('_RoughnessMax', 1)),
    f32('occlusion_strength', 'litEffect', float('_OcclusionStrength', 1)),
    f32('two_sided_normal', 'litEffect', float('_TwoSidedNormal', 0)),
    f32('base_uv_set', 'litEffect', float('_BaseUVSet', 0)),
    f32('pbr_uv_set', 'litEffect', float('_BasePbrMapUVSet', 0)),
    f32(
      'base_texture_map_count',
      'litEffect',
      float('_BaseTextureMapCount', 0),
      '0 / 1 metallic from MRO.r, 2 from _Metallic',
    ),
    f32('base_tint_cover', 'litEffect', float('_BaseColorTintCover', 0)),
    f32('metallic', 'litEffect', float('_Metallic', 0)),
    f32('brighter_scale', 'litEffect', float('_BaseColorBrighterScale', 1)),
    f32('ignore_post_exposure', 'litEffect', float('_IgnorePostExposure', 0)),
    vec4('emissive_color', 'litEmissive', color('_EmissiveColor', WHITE), 'HDR, × map.r'),
    vec4('emissive_color_g', 'litEmissive', color('_EmissiveColorG', BLACK_OPAQUE), 'HDR, × map.g'),
    vec4('emissive_color_b', 'litEmissive', color('_EmissiveColorB', BLACK_OPAQUE), 'HDR, × map.b'),
    vec4('emissive_color_a', 'litEmissive', color('_EmissiveColorA', BLACK_OPAQUE), 'HDR, × map.a'),
    vec4('emissive_st', 'litEmissive', vector('_EmissiveMap_ST', IDENTITY_ST)),
    vec4('emissive_speed', 'litEmissive', vector('_EmissiveSpeed', ZERO4), 'xy scroll per second'),
    f32('emissive_uv_set', 'litEmissive', float('_EmissiveUVSet', 0)),
    f32('emissive_type', 'litEmissive', float('_EmissiveType', 0), '1 adds the g / b / a colors'),
    f32('albedo_affect_emissive', 'litEmissive', float('_AlbedoAffectEmissive', 1), '0 × albedo'),
    f32('emissive_remap', 'litEmissive', float('_EmissiveRemap', 1)),
    f32(
      'emissive_mask_channel',
      'litEmissiveMask',
      float('_EmissiveMaskChannel', 0),
      '1 base A, 2 normal B, 3 normal A / MRO A',
    ),
    f32('enable_emissive_map', 'litEmissiveMask', float('_EnableEmissiveMap', 0)),
    vec4('detail_st', 'litDetail', vector('_DetailMap_ST', IDENTITY_ST)),
    vec4(
      'detail_overlay_color',
      'litDetail',
      color('_DetailOverlayColor', [0, 0, 0, 0]),
      'albedo tint, a = how far it replaces the albedo',
    ),
    f32('detail_uv_set', 'litDetail', float('_DetailUVSet', 0)),
    f32(
      'detail_mode',
      'litDetail',
      float('_DetailMode', 0),
      '0 normal / roughness A / albedo tint, 1 normal / roughness B / occlusion A',
    ),
    f32(
      'detail_mask_mode',
      'litDetail',
      float('_DetailMaskMode', 0),
      '0 all, 1 detail A, 2 base A, 3 normal B, 4 normal A / MRO A',
    ),
    f32('detail_normal_intensity', 'litDetail', float('_DetailNormalIntensity', 1)),
    f32('detail_brighter_scale', 'litDetail', float('_DetailBaseColorBrighterScale', 1)),
    f32('detail_pbr_intensity', 'litDetail', float('_DetailPBRIntensity', 1)),
    f32('detail_falloff_start', 'litDetail', float('_DetailFalloffStart', 750), 'view metres'),
    f32('detail_falloff_end', 'litDetail', float('_DetailFalloffEnd', 800), 'view metres'),
    vec4('parallax_color', 'litParallax', color('_ParallaxColor', WHITE, false, 'linear'), 'HDR'),
    vec4(
      'parallax_color_dark',
      'litParallax',
      color('_ParallaxColorDark', BLACK_OPAQUE, false, 'linear'),
      'HDR',
    ),
    f32('parallax_strength', 'litParallax', float('_ParallaxStrength', 0)),
    f32('parallax_march_num', 'litParallax', float('_ParallaxMarchNum', 2), 'steps, at most 20'),
    f32('parallax_tiling', 'litParallax', float('_ParallaxTilling', 1)),
    f32('parallax_anim_speed', 'litParallax', float('_ParallaxAnimSpeed', 0)),
    f32('parallax_anim_random', 'litParallax', float('_ParallaxAnimRandom', 0)),
    f32('parallax_min_brightness', 'litParallax', float('_ParallaxMinBrightness', 0)),
    f32('parallax_fresnel_strength', 'litParallax', float('_ParallaxFresnelStrength', 1)),
    f32('parallax_ignore_post_exposure', 'litParallax', float('_ParallaxIgnorePostExposure', 0)),
    f32('parallax_mask_channel', 'litParallax', float('_ParallaxMaskChannel', 0), '≥ 2: MRO.a'),
    f32('parallax_uv_type', 'litParallax', float('_ParallaxMapUVType', 0)),
    f32('parallax_mask_by_layer_blend', 'litParallax', float('_ParallaxMaskByLayerBlend', 0)),
    f32('parallax_noise_tiling', 'litParallax', float('_ParallaxNoiseMapTilling', 1)),
    f32('parallax_intensity', 'litParallax', float('_ParallaxIntensity', 1)),
    ...HOUDINI_VAT_FIELDS,
    vec4('dissolve_st', 'litDissolve', vector('_DissolveTex_ST', IDENTITY_ST)),
    vec4('dissolve_uv_speed', 'litDissolve', vector('_DissolveUVSpeed', ZERO4)),
    vec4('dissolve_dir', 'litDissolve', vector('_DissolveDir', ZERO4), 'object-space scan axis'),
    vec4(
      'dissolve_emissive_color',
      'litDissolve',
      color('_DissolveEmissiveColor', BLACK_OPAQUE, false, 'linear'),
      'HDR',
    ),
    rotationField('dissolve_uv_rotate', 'litDissolve', '_DissolveUVRotate'),
    f32('dissolve_uv_set', 'litDissolve', float('_DissolveUVSet', 0)),
    f32('dissolve_schedule_offset', 'litDissolve', float('_DissolveScheduleOffset', 0)),
    f32('dissolve_scan_width', 'litDissolve', float('_DissolveScanWidth', 1)),
    f32('dissolve_scan_schedule', 'litDissolve', float('_DissolveScanSchedule', 0)),
    f32('dissolve_edge_sharp', 'litDissolve', float('_DissolveEdgeSharp', 1)),
    f32('dissolve_emissive_edge', 'litDissolve', float('_DissolveEmissiveEdge', 0)),
  ],
};

// ---------------------------------------------------------------------------------------
// HGRPVfxAdvanceParams — HGRP/Effect/VFXAdvance
// ---------------------------------------------------------------------------------------

// A layer's UV: the UV set weights, the scroll, the rotation matrix the editor bakes from its
// angle, and the tiling (one expression per layer).
function vfxAdvanceLayerFields(
  name: string,
  subsystem: 'vfxAdvance' | 'vfxAdvanceMask' | 'vfxAdvanceBlend' | 'vfxAdvanceDissolve',
  keys: { speed: string; weights: string; rotate: string; st: string },
  custom: 'x' | 'y',
): HGRPUniformField[] {
  return [
    vec4(
      `${name}_uv_speed`,
      subsystem,
      vector(keys.speed, ZERO4),
      `xy scroll per second, zw per unit of custom1.${custom}`,
    ),
    vec4(
      `${name}_uv_weights`,
      subsystem,
      vector(keys.weights, [1, 0, 0, 0]),
      'x uv0, y uv1, z polar uv, w screen uv',
    ),
    vec4(
      `${name}_uv_rotate`,
      subsystem,
      vector(keys.rotate, IDENTITY_ROTATION),
      '2x2 rotation about the UV centre, rows xy / zw',
    ),
    vec4(`${name}_st`, subsystem, vector(keys.st, IDENTITY_ST), 'tiling xy, offset zw'),
  ];
}

export const HGRP_VFXADVANCE_PARAMS: HGRPParamsStruct = {
  structName: 'HGRPVfxAdvanceParams',
  uniformVar: 'hgrp_vfxadvance',
  variants: ['VFXAdvance', 'VFXCaptureMesh'],
  header:
    'Uniform block for HGRP/Effect/VFXAdvance (materials/HGRPVfxAdvance.wgsl,\n' +
    'its vfxadvance ForwardOnly pass): the main map under a tint, and the mask, blend,\n' +
    'directional cut-off and dissolve the entity effect overlays switch on by keyword.',
  fields: [
    vec4('tint_color', 'vfxAdvance', color('_TintColor', WHITE), 'base tint, a = opacity'),
    ...vfxAdvanceLayerFields(
      'main',
      'vfxAdvance',
      {
        speed: '_MainTexUVSpeed',
        weights: '_MainTexUVWeights',
        rotate: '_MainTexUVRotateMat',
        st: '_MainTex_ST',
      },
      'x',
    ),
    {
      name: 'near_fade',
      type: 'vec4',
      subsystem: 'vfxAdvance',
      params: [NEAR_FADE_START, NEAR_FADE_END, NEAR_FADE_START2, NEAR_FADE_END2],
      pack: (material) => [
        readHGRPParam(material, NEAR_FADE_START) as number,
        readHGRPParam(material, NEAR_FADE_END) as number,
        readHGRPParam(material, NEAR_FADE_START2) as number,
        readHGRPParam(material, NEAR_FADE_END2) as number,
      ],
      comment: '_NearCameraFadeDistance Start / End / Start2 / End2 (view depth, metres)',
    },
    f32(
      'tint_intensity',
      'vfxAdvance',
      float('_TintColorIntensity', 1),
      'HDR multiplier on the tint rgb',
    ),
    f32('tint_alpha', 'vfxAdvance', float('_TintColorAlpha', 1)),
    f32('blend_mode', 'vfxAdvance', float('_BlendMode', 1), '0 alpha (premultiplied), 1 additive'),
    f32('disable_vert_color', 'vfxAdvance', float('_DisableVertColor', 0)),
    f32(
      'in_particle',
      'vfxAdvance',
      float('_InParticle', 1),
      'uv1 from TEXCOORD0.zw and custom1 from TEXCOORD1 (the particle stream layout)',
    ),
    f32('use_main_as_alpha', 'vfxAdvance', float('_UseMainTexAsAlpha', 1)),
    f32(
      'ignore_post_exposure',
      'vfxAdvance',
      float('_IgnorePostExposure', 1),
      'written pre-divided by the exposure, so the post pass leaves it as authored',
    ),
    f32('use_near_fade', 'vfxAdvance', float('_UseNearCameraFade', 0)),
    ...vfxAdvanceLayerFields(
      'mask',
      'vfxAdvanceMask',
      {
        speed: '_MaskTexUVSpeed',
        weights: '_MaskTexUVWeights',
        rotate: '_MaskTexUVRotateMat',
        st: '_MaskTex_ST',
      },
      'y',
    ),
    f32(
      'use_mask_as_alpha',
      'vfxAdvanceMask',
      float('_UseMaskTexAsAlpha', 1),
      'read as (1, 1, 1, r)',
    ),
    vec4(
      'blend_tint',
      'vfxAdvanceBlend',
      color('_BlendTint', WHITE),
      'HDR tint on the blend map, a scales its coverage',
    ),
    ...vfxAdvanceLayerFields(
      'blend',
      'vfxAdvanceBlend',
      {
        speed: '_BlendTexUVSpeed',
        weights: '_BlendTexUVWeights',
        rotate: '_BlendTexUVRotateMat',
        st: '_BlendTex_ST',
      },
      'y',
    ),
    f32('blend_disable_vert_color', 'vfxAdvanceBlend', float('_BlendDisableVertColor', 0)),
    vec4(
      'cut_off_direction',
      'vfxAdvanceCutOff',
      vector('_CutOffDirection', [0, 1, 0, 0]),
      'xyz the axis the clip runs along',
    ),
    f32(
      'cut_off_pos_y',
      'vfxAdvanceCutOff',
      float('_CutOffPosY', 1),
      'clip position along the axis',
    ),
    f32('cut_off_width', 'vfxAdvanceCutOff', float('_CutOffWidth', 1), 'solid span below the clip'),
    f32(
      'cut_off_transition',
      'vfxAdvanceCutOff',
      float('_CutOffTransition', 1),
      'span past the solid one over which the opacity fades out',
    ),
    f32('cut_off_affect_opacity', 'vfxAdvanceCutOff', float('_CutOffAffectOpacity', 1)),
    f32(
      'cut_off_affect_dissolve',
      'vfxAdvanceCutOff',
      float('_CutOffAffectDissolve', 0),
      'clip distance added to the dissolve progress',
    ),
    f32(
      'cut_off_space',
      'vfxAdvanceCutOff',
      float('_CutOffSpace', 0),
      '0 object-space position, 1 world position',
    ),
    vec4(
      'dissolve_emissive_color',
      'vfxAdvanceDissolve',
      color('_DissolveEmissiveColor', ZERO4),
      'HDR color of the dissolve edge',
    ),
    ...vfxAdvanceLayerFields(
      'dissolve',
      'vfxAdvanceDissolve',
      {
        speed: '_DissolveUVSpeed',
        weights: '_DissolveUVWeights',
        rotate: '_DissolveUVRotateMat',
        st: '_DissolveTex_ST',
      },
      'y',
    ),
    f32(
      'dissolve_schedule_offset',
      'vfxAdvanceDissolve',
      float('_DissolveScheduleOffset', 0),
      'dissolve progress, added to custom1.z',
    ),
    f32('dissolve_edge_sharp', 'vfxAdvanceDissolve', float('_DissolveEdgeSharp', 1)),
    f32('dissolve_emissive_edge', 'vfxAdvanceDissolve', float('_DissolveEmissiveEdge', 0)),
    vec4(
      'fresnel_color',
      'fresnel',
      color('_FresnelColor', WHITE),
      'HDR rim color, a = how far it replaces the color',
    ),
    f32('fresnel_bias', 'fresnel', float('_FresnelBias', 0)),
    f32('fresnel_power', 'fresnel', float('_FresnelPower', 1)),
    f32(
      'fresnel_flip',
      'fresnel',
      float('_FresnelFlip', 0.001),
      'lerp between 1 - f (edges) and f (facing)',
    ),
    f32('fresnel_affect_opacity', 'fresnel', float('_FresnelAffectOpacity', 1)),
    f32('screen_uv_use_depth', 'screenUv', float('_ScreenUVUseDepth', 1)),
    f32('pos_y_as_screen_v', 'screenUv', float('_UsePosYAsScreenV', 0)),
    vec4(
      'override_local_pos',
      'screenUv',
      vector('_OverrideLocalPos', ZERO4),
      'afterimage vertical screen-V shift subtracted on VFXCaptureMesh',
    ),
  ],
};

// ---------------------------------------------------------------------------------------
// HGRPOverlayShadowParams — HGRP/CharacterNPR_OverlayShadow (the shadow shells)
// ---------------------------------------------------------------------------------------

export const HGRP_OVERLAY_SHADOW_PARAMS: HGRPParamsStruct = {
  structName: 'HGRPOverlayShadowParams',
  uniformVar: 'hgrp_overlay_shadow',
  variants: ['CharacterNPR_OverlayShadow'],
  header:
    'Uniform block for HGRP/CharacterNPR_OverlayShadow, the unlit multiply shells (eye-white\n' +
    'shadow, hair shadow): a color and the choice of the mask channel that carries the density.',
  fields: [
    vec4(
      'base_color',
      'base',
      color('_BaseColor', WHITE, true),
      'the shadow tint; a scales the density',
    ),
    f32(
      'use_gray_as_alpha',
      'base',
      float('_UseGrayAsAlpha', 0, TOGGLE),
      'density from the mask R (and the tint alone) instead of the mask alpha (and rgb x tint)',
    ),
  ],
};

// ---------------------------------------------------------------------------------------
// HGRPVfxWaterParams — HGRP/Effect/VFXWater
// ---------------------------------------------------------------------------------------

export const HGRP_VFXWATER_PARAMS: HGRPParamsStruct = {
  structName: 'HGRPVfxWaterParams',
  uniformVar: 'hgrp_vfxwater',
  variants: ['VFXWater', 'VFXWaterRefract'],
  header:
    'Uniform block for HGRP/Effect/VFXWater and VFXWaterRefract (materials/HGRPVfxWater.wgsl,\n' +
    'materials/HGRPVfxWaterRefract.wgsl): the tinted main map, the opacity terms, the surface\n' +
    'light, the disturb map, vertex offset, refraction, normal, mask, dissolve and VAT.',
  fields: [
    vec4('tint_color', 'vfxWater', color('_TintColor', WHITE, false, 'linear')),
    ...effectLayerFields('main', 'vfxWater', {
      weights: '_MainTexUVWeights',
      speed: '_MainTexUVSpeed',
      rotate: '_MainTexUVRotateMat',
      st: '_MainTex_ST',
    }),
    nearFadeField('vfxWater'),
    f32(
      'in_particle',
      'vfxWater',
      float('_InParticle', 0),
      'uv1 from TEXCOORD0.zw, custom1 from TEXCOORD1',
    ),
    f32('disable_vert_color', 'vfxWater', float('_DisableVertColor', 0)),
    f32('tint_intensity', 'vfxWater', float('_TintColorIntensity', 1)),
    f32('tint_alpha', 'vfxWater', float('_TintColorAlpha', 1)),
    f32('main_as_alpha', 'vfxWater', float('_UseMainTexAsAlpha', 1), 'alpha from the main map red'),
    f32('use_near_fade', 'vfxWater', float('_UseNearCameraFade', 0)),
    f32('ignore_post_exposure', 'vfxWater', float('_IgnorePostExposure', 0)),
    f32('use_lighting', 'vfxWater', float('_UseLighting', 1), '1 lit albedo, 0 emission'),
    f32('metallic', 'vfxWater', float('_Metallic', 1)),
    f32('roughness', 'vfxWater', float('_Roughness', 1), 'perceptual'),
    f32('specular', 'vfxWater', float('_Specular', 1), 'dielectric F0 = 0.08 x specular'),
    f32('dir_specular_strength', 'vfxWater', float('_DirSpecularStrength', 1)),
    f32('fresnel_strength', 'vfxWater', float('_FresnelStrength', 0)),
    f32('indirect_saturation', 'vfxWater', float('_IndirectSaturation', 0)),
    f32('use_fresnel_as_opacity', 'vfxWater', float('_UseFresnelAsOpacity', 0)),
    f32('use_vertex_color_as_opacity', 'vfxWater', float('_UseVertexColorAsOpacity', 0)),
    f32(
      'water_random_uv',
      'vfxWater',
      float('_WaterRandomUV', 0),
      'main UV jittered by the object position',
    ),
    ...effectLayerFields('disturb', 'waterDisturb', {
      weights: '_DisturbUVWeights1',
      speed: '_DisturbUVSpeed1',
      rotate: '_DisturbUVRotateMat1',
      st: '_DisturbTex1_ST',
    }),
    f32('bi_disturb', 'waterDisturb', float('_Bi_Disturb', 0), 'the map read as signed'),
    f32(
      'disturb_normal',
      'waterDisturb',
      float('_DisturbTex1Normal', 0),
      'offset from the AG pair',
    ),
    f32('disturb_u', 'waterDisturb', float('_DisturbUIntensity1', 0)),
    f32('disturb_v', 'waterDisturb', float('_DisturbVIntensity1', 0)),
    f32('main_use_disturb', 'waterDisturb', float('_MainTexUseDisturb', 1)),
    vec4(
      'offset_dir',
      'waterVertexOffset',
      vector('_OffsetDir', [0, 0, 0, 0]),
      'xyz the axis, w the push per unit of custom1.y',
    ),
    vec4(
      'offset_speed',
      'waterVertexOffset',
      vector('_OffsetSpeed', [0, 0, 0, 0]),
      'xy per second, zw per unit of custom1.y',
    ),
    vec4('offset_tex_st', 'waterVertexOffset', vector('_OffsetTex_ST', IDENTITY_ST)),
    f32('offset_intensity', 'waterVertexOffset', float('_OffsetIntensity', 0)),
    f32(
      'offset_switch_dir',
      'waterVertexOffset',
      float('_OffsetSwitchDir', 0),
      '0 object axis, 1 world axis, 2 normal',
    ),
    f32('offset_uv_set', 'waterVertexOffset', float('_OffsetUVSet', 0), '0 uv0, 1 uv1'),
    f32('bi_offset', 'waterVertexOffset', float('_Bi_Offset', 0), 'the map read as signed'),
    f32('exp_threshold', 'vfxWaterRefract', float('_ExpThreshold', 1)),
    f32('exp_intensity', 'vfxWaterRefract', float('_ExpIntensity', 0)),
    f32('use_refract', 'vfxWaterRefract', float('_UseRefract', 0)),
    vec4('refract_tint', 'vfxWaterRefract', color('_RefractTint', WHITE)),
    f32('refract_thickness', 'vfxWaterRefract', float('_RefractThickness', 0.01)),
    f32('ior', 'vfxWaterRefract', float('_IoR', 0.8)),
    f32('refract_brightness', 'vfxWaterRefract', float('_RefractBrightness', 1)),
    f32('refraction_contribution', 'vfxWaterRefract', float('_RefractionContribution', 1)),
    f32('is_scene_effect', 'vfxWaterRefract', float('_IsSceneEffect', 0)),
    vec4('vfx_params1', 'vfxWaterRefract', vector('_VFXParams1', [1, 1, 1, 1])),
    ...effectLayerFields('normal', 'waterRefractNormal', {
      weights: '_NormalMapUVWeights',
      speed: '_NormalMapUVSpeed',
      rotate: '_NormalMapUVRotateMat',
      st: '_NormalMap_ST',
    }),
    f32('normal_scale', 'waterRefractNormal', float('_NormalScale', 1)),
    f32('normal_use_disturb', 'waterRefractNormal', float('_NormalMapUseDisturb', 1)),
    ...effectLayerFields('mask', 'waterRefractMask', {
      weights: '_MaskTexUVWeights',
      speed: '_MaskTexUVSpeed',
      rotate: '_MaskTexUVRotateMat',
      st: '_MaskTex_ST',
    }),
    f32('mask_as_alpha', 'waterRefractMask', float('_UseMaskTexAsAlpha', 1)),
    f32('mask_use_disturb', 'waterRefractMask', float('_MaskTexUseDisturb', 0)),
    ...effectLayerFields('dissolve', 'waterRefractDissolve', {
      weights: '_DissolveUVWeights',
      speed: '_DissolveUVSpeed',
      rotate: '_DissolveUVRotateMat',
      st: '_DissolveTex_ST',
    }),
    f32('dissolve_schedule_offset', 'waterRefractDissolve', float('_DissolveScheduleOffset', 0)),
    f32('dissolve_edge_sharp', 'waterRefractDissolve', float('_DissolveEdgeSharp', 1)),
    f32('soft_distance', 'waterRefractSoftBlend', float('_SoftDistance', 0.001)),
    f32('soft_bias', 'waterRefractSoftBlend', float('_SoftBias', 0)),
    vec4('subsurface_color', 'waterRefractSubsurface', color('_SubsurfaceColor', WHITE)),
    f32('subsurface_indirect', 'waterRefractSubsurface', float('_SubsurfaceIndirect', 1)),
    f32('subsurface_hue', 'waterRefractSubsurface', float('_SubsurfaceHue', 1)),
    f32('subsurface_saturation', 'waterRefractSubsurface', float('_SubsurfaceSaturation', 1)),
    f32('subsurface_value', 'waterRefractSubsurface', float('_SubsurfaceValue', 1)),
    ...HOUDINI_VAT_FIELDS,
  ],
};

// ---------------------------------------------------------------------------------------
// HGRPVfxCharacterOutlineParams — HGRP/Effect/VFXCharacterOutline
// ---------------------------------------------------------------------------------------

export const HGRP_VFXCHARACTEROUTLINE_PARAMS: HGRPParamsStruct = {
  structName: 'HGRPVfxCharacterOutlineParams',
  uniformVar: 'hgrp_vfxcharacteroutline',
  variants: ['VFXCharacterOutline'],
  header:
    'Uniform block for HGRP/Effect/VFXCharacterOutline (materials/HGRPVfxCharacterOutline.wgsl,\n' +
    "its vfxcharacteroutline ForwardOnly pass): the hull's width and depth\n" +
    'push, and the tint it is filled with.',
  fields: [
    vec4('tint_color', 'vfxCharacterOutline', color('_TintColor', WHITE)),
    f32('tint_intensity', 'vfxCharacterOutline', float('_TintColorIntensity', 1)),
    f32('tint_alpha', 'vfxCharacterOutline', float('_TintColorAlpha', 1)),
    f32('ignore_post_exposure', 'vfxCharacterOutline', float('_IgnorePostExposure', 1)),
    f32(
      'average_normal',
      'vfxCharacterOutline',
      float('_OutlineAverageNormal', 1),
      'extrude along the baked smooth normal',
    ),
    f32('width', 'vfxCharacterOutline', float('_OutlineWidth', 0.05)),
    f32(
      'far_width',
      'vfxCharacterOutline',
      float('_OutlineFarWidth', 100),
      'cap of the screen-constant width factor; past it the width is world-constant',
    ),
    f32('offset_z', 'vfxCharacterOutline', float('_OutlineOffsetZ', 0), '0.1 m per unit, away'),
    f32('use_focus', 'vfxCharacterOutline', float('_UseFocusScreenCenter', 0)),
    f32('focus_inner', 'vfxCharacterOutline', float('_FocusScreenCenterInnerSize', 0.5)),
    f32('focus_outer', 'vfxCharacterOutline', float('_FocusScreenCenterOuterRange', 0.5)),
  ],
};

// ---------------------------------------------------------------------------------------
// HGRPVfxCharacterGrowingParams — HGRP/Effect/VFXCharacterGrowing
// ---------------------------------------------------------------------------------------

export const HGRP_VFXCHARACTERGROWING_PARAMS: HGRPParamsStruct = {
  structName: 'HGRPVfxCharacterGrowingParams',
  uniformVar: 'hgrp_vfxcharactergrowing',
  variants: ['VFXCharacterGrowing'],
  header:
    'Uniform block for HGRP/Effect/VFXCharacterGrowing (materials/HGRPVfxCharacterGrowing.wgsl,\n' +
    'its vfxcharactergrowing ForwardOnly pass): the cut-off plane and its\n' +
    'band, the tint and its bloom boost, and the band-masked vertex jitter.',
  fields: [
    vec4('tint_color', 'vfxCharacterGrowing', color('_TintColor', WHITE)),
    vec4(
      'cut_off_direction',
      'vfxCharacterGrowing',
      vector('_CutOffDirection', [0, 1, 0, 0]),
      'world axis the plane is measured along (xyz)',
    ),
    f32('tint_intensity', 'vfxCharacterGrowing', float('_TintColorIntensity', 1)),
    f32('tint_alpha', 'vfxCharacterGrowing', float('_TintColorAlpha', 1)),
    f32('ignore_post_exposure', 'vfxCharacterGrowing', float('_IgnorePostExposure', 1)),
    f32('exp_threshold', 'vfxCharacterGrowing', float('_ExpThreshold', 1)),
    f32('exp_intensity', 'vfxCharacterGrowing', float('_ExpIntensity', 0)),
    f32('cut_off_pos', 'vfxCharacterGrowing', float('_CutOffPosY', 1), 'plane position (world)'),
    f32('cut_off_width', 'vfxCharacterGrowing', float('_CutOffWidth', 1)),
    f32('cut_off_transition', 'vfxCharacterGrowing', float('_CutOffTransition', 1)),
    f32('jitter_scale_x', 'vfxCharacterGrowing', float('_VertexAnimationScaleX', 0)),
    f32('jitter_scale_y', 'vfxCharacterGrowing', float('_VertexAnimationScaleY', 0)),
    f32('jitter_speed', 'vfxCharacterGrowing', float('_VertexAnimationSpeed', 0)),
    f32('jitter_uv_scale_x', 'vfxCharacterGrowing', float('_VertexAnimationUVScaleX', 0)),
    f32('jitter_uv_scale_y', 'vfxCharacterGrowing', float('_VertexAnimationUVScaleY', 0)),
  ],
};

// ---------------------------------------------------------------------------------------
// HGRPLeafParams — HGRP/Foliage/Leaf
// ---------------------------------------------------------------------------------------

export const HGRP_LEAF_PARAMS: HGRPParamsStruct = {
  structName: 'HGRPLeafParams',
  uniformVar: 'hgrp_leaf',
  variants: ['Leaf'],
  header:
    'Uniform block for HGRP/Foliage/Leaf (materials/HGRPLeaf.wgsl,\n' +
    'its leaf GBuffer pass and the deferred two-sided foliage lighting): the alpha-tested base map,\n' +
    'the packed normal / roughness / transmission map and the foliage light terms.',
  fields: [
    vec4('base_color', 'leaf', color('_BaseColor', WHITE)),
    f32('brighter_scale', 'leaf', float('_BaseColorBrighterScale', 1)),
    f32('base_tint_cover', 'leaf', float('_BaseColorTintCover', 0)),
    f32('alpha_test', 'leaf', float('_EnableAlphaTest', 0), '_ALPHATEST_ON'),
    f32('alpha_clip_threshold', 'leaf', float('_AlphaClipThreshold', 0.5)),
    f32('normal_scale', 'leaf', float('_NormalScale', 1)),
    f32('two_sided_normal', 'leaf', float('_TwoSidedNormal', 0)),
    f32('roughness_min', 'leaf', float('_RoughnessMin', 0)),
    f32('roughness_max', 'leaf', float('_RoughnessMax', 1)),
    f32('reflectance', 'leaf', float('_Reflectance', 0), 'F0 = 0.08 (round(7 r) 0.10714 + 0.5)'),
    f32('transmission', 'leaf', float('_Transmission', 0.2)),
    f32('subsurface', 'leaf', float('_SubsurfaceIntensity', 0)),
    f32('backface_gi', 'leaf', float('_backfaceGiIntensity', 0.2)),
    f32('occlusion_strength', 'leaf', float('_OcclusionStrength', 1)),
    f32('occlusion_shadow', 'leaf', float('_OcclusionShadow', 0)),
    f32('ao_transmission_start', 'leaf', float('_AoAffectTransmissionStart', 0)),
    f32('ao_transmission_range', 'leaf', float('_AoAffectTransmissionRange', 0.01)),
    f32('ao_subsurface_start', 'leaf', float('_AoAffectSubsurfaceStart', 0)),
    f32('ao_subsurface_range', 'leaf', float('_AoAffectSubsurfaceRange', 0.01)),
    f32('fake_shadow_pow', 'leaf', float('_FakeDirectionalShadowPow', 1)),
    f32('fake_shadow_strength', 'leaf', float('_FakeDirectionalShadowStrength', 0)),
    f32('diffuse_vertex_normal', 'leaf', float('_DiffuseUseVertexNormal', 1)),
  ],
};

// ---------------------------------------------------------------------------------------
// HGRPVfxDecalParams — HGRP/Effect/VFXDecal
// ---------------------------------------------------------------------------------------

// A decal layer's UV: the box xz or the polar set (`_<Layer>SwitchUV`), scrolled by time and by
// the layer's custom-data float, rotated about the centre, tiled.
function decalLayerFields(
  prefix: string,
  subsystem: HGRPSubsystemId,
  keys: { speed?: string; rotate?: string; st: string; custom?: string; switchUv: string },
): HGRPUniformField[] {
  return [
    ...(keys.speed
      ? [
          vec4(
            `${prefix}_uv_speed`,
            subsystem,
            vector(keys.speed, ZERO4),
            'xy scroll per second, zw per unit of the custom data',
          ),
        ]
      : []),
    ...(keys.rotate ? [rotationField(`${prefix}_uv_rotate`, subsystem, keys.rotate)] : []),
    vec4(`${prefix}_st`, subsystem, vector(keys.st, IDENTITY_ST)),
    ...(keys.custom ? [f32(`${prefix}_custom`, subsystem, float(keys.custom, 0))] : []),
    f32(`${prefix}_switch_uv`, subsystem, float(keys.switchUv, 0), '0 box xz, 2 polar'),
  ];
}

export const HGRP_VFXDECAL_PARAMS: HGRPParamsStruct = {
  structName: 'HGRPVfxDecalParams',
  uniformVar: 'hgrp_vfxdecal',
  variants: ['VFXDecal'],
  header:
    'Uniform block for HGRP/Effect/VFXDecal (materials/HGRPVfxDecal.wgsl, its VFXDecal\n' +
    'pass): the box fades, the main map and its layers.',
  fields: [
    vec4('base_color', 'vfxDecal', color('_DecalBaseColor', WHITE)),
    f32('tint_alpha', 'vfxDecal', float('_TintColorAlpha', 1)),
    f32('height_fade', 'vfxDecal', float('_HeightFade', 0), 'box-local y over which it fades'),
    f32('height_fade_offset', 'vfxDecal', float('_HeightFadeOffset', 0)),
    f32('edge_fade_x', 'vfxDecal', float('_EdgeFadeX', 0)),
    f32('edge_fade_z', 'vfxDecal', float('_EdgeFadeZ', 0)),
    f32('edge_fade_intensity', 'vfxDecal', float('_EdgeFadeIntensity', 0.001)),
    f32('ignore_post_exposure', 'vfxDecal', float('_IgnorePostExposure', 1)),
    nearFadeField('vfxDecal'),
    f32('use_near_fade', 'vfxDecal', float('_UseNearCameraFade', 0)),
    ...decalLayerFields('main', 'vfxDecal', {
      speed: '_MainTexUVSpeed',
      rotate: '_MainTexUVRotate',
      st: '_MainTex_ST',
      custom: '_MainCustomData',
      switchUv: '_MainSwitchUV',
    }),
    f32('main_use_disturb', 'vfxDecal', float('_MainTexUseDisturb', 1)),
    f32('main_as_alpha', 'vfxDecal', float('_UseMainTexAsAlpha', 1)),
    ...decalLayerFields('weight', 'decalWeight', {
      st: '_WeightTex_ST',
      switchUv: '_WeightSwitchUV',
    }),
    f32('weight_intensity', 'decalWeight', float('_WeightTexIntensity', 1)),
    ...decalLayerFields('disturb', 'decalDisturb', {
      speed: '_DisturbUVSpeed1',
      st: '_DisturbTex1_ST',
      custom: '_DisturbCustomData',
      switchUv: '_DisturbSwitchUV',
    }),
    f32('bi_disturb', 'decalDisturb', float('_Bi_Disturb', 0), 'the map read as signed'),
    f32('disturb_u', 'decalDisturb', float('_DisturbUIntensity1', 0)),
    f32('disturb_v', 'decalDisturb', float('_DisturbVIntensity1', 0)),
    f32('disturb_use_weight', 'decalDisturb', float('_DisturbUseWeight', 1)),
    ...decalLayerFields('mask', 'decalMask', {
      speed: '_MaskTexUVSpeed',
      rotate: '_MaskTexUVRotate',
      st: '_MaskTex_ST',
      custom: '_MaskCustomData',
      switchUv: '_MaskSwitchUV',
    }),
    f32('mask_use_disturb', 'decalMask', float('_MaskTexUseDisturb', 0)),
    f32('mask_as_alpha', 'decalMask', float('_UseMaskTexAsAlpha', 1)),
    f32('parallax_scale', 'decalParallax', float('_ParallaxScale', 0.2)),
    vec4('crack_color', 'decalParallax', color('_CrackColor', ZERO4)),
    vec4('crack_noise_color', 'decalParallax', color('_CrackNoiseColor', ZERO4)),
    f32('crack_noise_intensity', 'decalParallax', float('_CrackNoiseIntensity', 1)),
    vec4('crack_noise_st', 'decalParallax', vector('_CrackNoiseTex_ST', IDENTITY_ST)),
    vec4('crack_noise_speed', 'decalParallax', vector('_CrackNoiseSpeed', ZERO4), 'xy per second'),
    f32('crack_noise_use_disturb', 'decalParallax', float('_ParallaxUseDisturb', 0)),
    f32(
      'crack_noise_switch_uv',
      'decalParallax',
      float('_ParallaxSwitchUV', 0),
      '0 box xz, 2 polar',
    ),
    vec4('blend_tint', 'decalBlend', color('_BlendTint', WHITE)),
    ...decalLayerFields('blend', 'decalBlend', {
      speed: '_BlendTexUVSpeed',
      rotate: '_BlendTexUVRotate',
      st: '_BlendTex_ST',
      custom: '_BlendCustomData',
      switchUv: '_BlendSwitchUV',
    }),
    f32('blend_use_disturb', 'decalBlend', float('_BlendTexUseDisturb', 0)),
    ...decalLayerFields('dissolve', 'decalDissolve', {
      speed: '_DissolveUVSpeed',
      rotate: '_DissolveUVRotate',
      st: '_DissolveTex_ST',
      switchUv: '_DissolveSwitchUV',
    }),
    vec4(
      'dissolve_custom',
      'decalDissolve',
      vector('_DissolveCustomData', ZERO4),
      'z scrolls the noise by its uv speed zw',
    ),
    f32('dissolve_use_disturb', 'decalDissolve', float('_DissolveTexUseDisturb', 0)),
    f32('dissolve_use_weight', 'decalDissolve', float('_DissolveUseWeight', 0)),
    f32('dissolve_schedule_offset', 'decalDissolve', float('_DissolveScheduleOffset', 0)),
    f32('dissolve_edge_sharp', 'decalDissolve', float('_DissolveEdgeSharp', 1)),
    f32('dissolve_emissive_edge', 'decalDissolve', float('_DissolveEmissiveEdge', 0)),
    vec4('dissolve_emissive_color', 'decalDissolve', color('_DissolveEmissiveColor', ZERO4)),
    f32('angle_falloff', 'decalNormalBlend', float('_AngleBlendFallOff', 1)),
    f32('fog_intensity', 'decalFog', float('_FogIntensity', 1)),
    f32('fog_fade_out_distance', 'decalFog', float('_FogIntensityFadeOutDistance', 2000)),
  ],
};

// ---------------------------------------------------------------------------------------
// HGRPFogSimpleParams — HGRP/FogSimple
// ---------------------------------------------------------------------------------------

export const HGRP_FOGSIMPLE_PARAMS: HGRPParamsStruct = {
  structName: 'HGRPFogSimpleParams',
  uniformVar: 'hgrp_fogsimple',
  variants: ['FogSimple'],
  header:
    'Uniform block for HGRP/FogSimple (materials/HGRPFogSimple.wgsl, its fogsimple\n' +
    'ForwardOnly pass): the base color over the shape mask and noise, the wind scroll, the\n' +
    'fresnel, the distance, top and soft fades.',
  fields: [
    vec4(
      'base_color',
      'fogSimple',
      color('_BaseColor', WHITE, false, 'linear'),
      'HDR; a scales the opacity',
    ),
    vec4('main_st', 'fogSimple', vector('_MainTex_ST', IDENTITY_ST)),
    vec4('noise_st', 'fogSimple', vector('_NoiseTex_ST', IDENTITY_ST)),
    f32('base_alpha_intensity', 'fogSimple', float('_BaseAlphaIntensity', 1)),
    f32('noise_intensity', 'fogSimple', float('_FogNoiseIntensity', 0)),
    f32('use_lighting', 'fogSimple', float('_UseLighting', 1), 'the key light color tints'),
    f32('use_wind', 'fogSimple', float('_UseWind', 0)),
    f32('wind_noise_intensity', 'fogSimple', float('_WindNoiseIntensity', 1)),
    f32('wind_noise_contrast', 'fogSimple', float('_WindNoiseContrast', 0)),
    f32('wind_scale', 'fogSimple', float('_WindScale', 1)),
    f32('use_separate_scale', 'fogSimple', float('_UseSeparateScale', 0)),
    f32('wind_scale_x', 'fogSimple', float('_WindScaleX', 1)),
    f32('wind_scale_y', 'fogSimple', float('_WindScaleY', 1)),
    f32('wind_dir_x', 'fogSimple', float('_WindDirX', 1)),
    f32('wind_dir_y', 'fogSimple', float('_WindDirY', 1)),
    f32('wind_speed', 'fogSimple', float('_WindSpeed', 0)),
    f32('use_fresnel', 'fogSimple', float('_UseFresnel', 0)),
    f32('flip_fresnel', 'fogSimple', float('_FlipFresnel', 1)),
    f32('fresnel_intensity', 'fogSimple', float('_FresnelIntensity', 0)),
    f32('fresnel_contract', 'fogSimple', float('_FresnelContract', 1)),
    f32(
      'object_center_distance_fade',
      'fogSimple',
      float('_UseObjectCenterDistanceFade', 0),
      'fade by the origin distance, else the view depth',
    ),
    f32('distance_fade_start', 'fogSimple', float('_DistanceFadeStart', 0.001)),
    f32('distance_fade_end', 'fogSimple', float('_DistanceFadeEnd', 0.001)),
    f32('near_fade_start', 'fogSimple', float('_NearCameraFadeDistanceStart', 0.001)),
    f32('near_fade_end', 'fogSimple', float('_NearCameraFadeDistanceEnd', 0.001)),
    f32('top_fade_contract', 'fogSimple', float('_TopFadeContract', 0)),
    f32('top_fade_offset', 'fogSimple', float('_TopFadeOffset', 1)),
    f32('soft_distance', 'softBlend', float('_SoftDistance', 1)),
  ],
};

// ---------------------------------------------------------------------------------------
// HGRPVfxFakeVolumeFogParams — HGRP/Effect/VFXFakeVolumeFog
// ---------------------------------------------------------------------------------------

export const HGRP_VFXFAKEVOLUMEFOG_PARAMS: HGRPParamsStruct = {
  structName: 'HGRPVfxFakeVolumeFogParams',
  uniformVar: 'hgrp_vfxfakevolumefog',
  variants: ['VFXFakeVolumeFog'],
  header:
    'Uniform block for HGRP/Effect/VFXFakeVolumeFog (materials/HGRPVfxFakeVolumeFog.wgsl, its\n' +
    'ForwardOnly pass): the fog color, its density along the view ray inside the unit box, the\n' +
    'edge, height and distance fades.',
  fields: [
    vec4('fog_color', 'fakeVolumeFog', color('_FogColor', WHITE), 'a scales the density'),
    f32('tint_alpha', 'fakeVolumeFog', float('_TintColorAlpha', 1)),
    f32('fog_exponent', 'fakeVolumeFog', float('_FogExponent', 0.005)),
    f32('fog_density', 'fakeVolumeFog', float('_FogDensity', 1)),
    f32('height_offset', 'fakeVolumeFog', float('_HeightOffset', 0.5)),
    f32('height_falloff', 'fakeVolumeFog', float('_HeightFalloff', 1)),
    f32('vertical_falloff_min', 'fakeVolumeFog', float('_VerticalFalloffMin', 1)),
    f32('vertical_falloff_max', 'fakeVolumeFog', float('_VerticalFalloffMax', 1)),
    f32('cube_edge_fade', 'fakeVolumeFog', float('_CubEdgeFade', 0.5)),
    f32('near_fade_distance', 'fakeVolumeFog', float('_NearFadeDistance', 0.001)),
    f32(
      'intensity_fade_use_center',
      'fakeVolumeFog',
      float('_FogIntensityFadeUseCenter', 0),
      'fade by the origin distance, else the fragment distance',
    ),
    f32('intensity_fade_distance', 'fakeVolumeFog', float('_FogIntensityFadeDistance', 1000)),
    f32('can_walk_in', 'fakeVolumeFog', float('_canWalkIn', 0)),
    f32('near_display', 'fakeVolumeFog', float('_nearDisplay', 0)),
    f32('near_display_distance', 'fakeVolumeFog', float('_NearDisplayDistance', 10)),
    f32('depth_start', 'fakeVolumeFog', float('_FogDepthStart', 0)),
    f32('depth_end', 'fakeVolumeFog', float('_FogDepthEnd', 0)),
    f32('ignore_post_exposure', 'fakeVolumeFog', float('_IgnorePostExposure', 1)),
  ],
};

// ---------------------------------------------------------------------------------------
// HGRPVfxSmokeSixWayParams — HGRP/Effect/VFXSmoke_SixWay
// ---------------------------------------------------------------------------------------

export const HGRP_VFXSMOKESIXWAY_PARAMS: HGRPParamsStruct = {
  structName: 'HGRPVfxSmokeSixWayParams',
  uniformVar: 'hgrp_vfxsmokesixway',
  variants: ['VFXSmoke_SixWay'],
  header:
    'Uniform block for HGRP/Effect/VFXSmoke_SixWay (materials/HGRPVfxSmokeSixWay.wgsl, its\n' +
    'ForwardOnly pass): the tint that shapes the absorption, the six-way lightmap layer, the\n' +
    'mask and dissolve layers and the fades.',
  fields: [
    vec4('tint_color', 'sixWay', color('_TintColor', WHITE), 'a = opacity'),
    vec4(
      'lightmap_uv_speed',
      'sixWay',
      vector('_LightMapUVSpeed', ZERO4),
      'xy scroll per second, zw per unit of custom1.x',
    ),
    rotationField('lightmap_uv_rotate', 'sixWay', '_LightMapUVRotate'),
    vec4('lightmap_st', 'sixWay', vector('_LightMapControls', IDENTITY_ST)),
    nearFadeField('sixWay'),
    f32('tint_intensity', 'sixWay', float('_TintColorIntensity', 1)),
    f32('tint_alpha', 'sixWay', float('_TintColorAlpha', 1)),
    f32('exp_threshold', 'sixWay', float('_ExpThreshold', 1)),
    f32('exp_intensity', 'sixWay', float('_ExpIntensity', 0)),
    f32('absorption', 'sixWay', float('_AbsorptionRange', 1)),
    f32('env_light_saturation', 'sixWay', float('_EnvLightSaturation', 1)),
    f32('disable_vert_color', 'sixWay', float('_DisableVertColor', 0)),
    f32('in_particle', 'sixWay', float('_InParticle', 1)),
    f32('use_near_fade', 'sixWay', float('_UseNearCameraFade', 0)),
    vec4(
      'mask_uv_speed',
      'sixWayMask',
      vector('_MaskTexUVSpeed', ZERO4),
      'xy scroll per second, zw per unit of custom1.y',
    ),
    rotationField('mask_uv_rotate', 'sixWayMask', '_MaskTexUVRotate'),
    vec4('mask_st', 'sixWayMask', vector('_MaskTex_ST', IDENTITY_ST)),
    f32('mask_as_alpha', 'sixWayMask', float('_UseMaskTexAsAlpha', 1)),
    f32('mask_uv_set', 'sixWayMask', float('_MaskUVSet', 0), '0 uv0, 1 uv1'),
    vec4(
      'dissolve_uv_speed',
      'sixWayDissolve',
      vector('_DissolveUVSpeed', ZERO4),
      'xy scroll per second, zw per unit of custom1.y',
    ),
    rotationField('dissolve_uv_rotate', 'sixWayDissolve', '_DissolveUVRotate'),
    vec4('dissolve_st', 'sixWayDissolve', vector('_DissolveTex_ST', IDENTITY_ST)),
    vec4('dissolve_emissive_color', 'sixWayDissolve', color('_DissolveEmissiveColor', ZERO4)),
    f32('dissolve_uv_set', 'sixWayDissolve', float('_DissolveUVSet', 0), '0 uv0, 1 uv1'),
    f32('dissolve_schedule_offset', 'sixWayDissolve', float('_DissolveScheduleOffset', 0)),
    f32('dissolve_edge_sharp', 'sixWayDissolve', float('_DissolveEdgeSharp', 1)),
    f32('dissolve_emissive_edge', 'sixWayDissolve', float('_DissolveEmissiveEdge', 0)),
    f32('soft_distance', 'softBlend', float('_SoftDistance', 0.001)),
    f32('soft_bias', 'softBlend', float('_SoftBias', 0)),
  ],
};

export const HGRP_PARAMS_STRUCTS: readonly HGRPParamsStruct[] = [
  HGRP_MATERIAL_PARAMS,
  HGRP_VFX_PARAMS,
  HGRP_VFXBASE_PARAMS,
  HGRP_VFXICE_PARAMS,
  HGRP_VFXREFRACT_PARAMS,
  HGRP_VFXRADIALBLUR_PARAMS,
  HGRP_VFXDITHERALPHA_PARAMS,
  HGRP_LITEFFECT_PARAMS,
  HGRP_VFXWATER_PARAMS,
  HGRP_OVERLAY_SHADOW_PARAMS,
  HGRP_VFXADVANCE_PARAMS,
  HGRP_VFXCHARACTEROUTLINE_PARAMS,
  HGRP_VFXCHARACTERGROWING_PARAMS,
  HGRP_VFXDECAL_PARAMS,
  HGRP_LEAF_PARAMS,
  HGRP_FOGSIMPLE_PARAMS,
  HGRP_VFXFAKEVOLUMEFOG_PARAMS,
  HGRP_VFXSMOKESIXWAY_PARAMS,
];

export function hgrpParamsStructForVariant(variant: HGRPShaderVariant): HGRPParamsStruct {
  const struct = HGRP_PARAMS_STRUCTS.find((candidate) => candidate.variants.includes(variant));
  if (!struct) {
    throw new Error(`HGRP contract: no params struct declared for variant ${variant}`);
  }
  return struct;
}
