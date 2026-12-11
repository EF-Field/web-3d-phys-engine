import { describe, expect, it, vi } from 'vitest';
import {
  color,
  createDefaultHGRPMaterial,
  createHGRPMaterialFromPreset,
  HGRP_MATERIAL_PARAMS_LAYOUT,
  HGRP_OVERLAY_SHADOW_PARAMS_LAYOUT,
  HGRP_PARAMS_STRUCTS,
  HGRP_STATIC_SUBSYSTEMS,
  HGRP_TEXTURE_SLOTS,
  HGRP_TEXTURE_SLOTS_BY_VARIANT,
  HGRP_TRANSPARENT_DEPTH_ONLY_SHADER,
  HGRP_TRANSPARENT_DEPTH_ONLY_SHADER_ID,
  HGRP_TUNABLE_COLORS,
  HGRP_TUNABLE_FLOATS,
  HGRP_VFX_PARAMS_LAYOUT,
  HGRP_VFXADVANCE_PARAMS_LAYOUT,
  HGRP_VFXBASE_PARAMS_LAYOUT,
  hgrpAllTextureBindings,
  hgrpSlotSrgb,
  hgrpApplyMaterialOverride,
  hgrpApplicableSubsystems,
  hgrpColorParamValue,
  hgrpDebugSlotId,
  hgrpDebugViewFragment,
  hgrpGeneratedFragment,
  hgrpGroup2BindingsFragment,
  hgrpHairYieldRef,
  HGRPMaterialDescriptor,
  hgrpMaterialTunables,
  hgrpOffStubFragment,
  hgrpOffStubWgsl,
  hgrpParticleShaderForId,
  hgrpParticleShaderId,
  hgrpParticleStreamsFragment,
  hgrpParticleTexcoordStreams,
  hgrpParticleVariantForShader,
  hgrpParamsLayoutForVariant,
  HGRPPermutation,
  hgrpPermutationForShaderId,
  hgrpPermutationShaderId,
  hgrpRefreshPermutation,
  hgrpRenderPhase,
  hgrpResolveObjectFrame,
  hgrpResolvePermutation,
  HGRPShaderVariant,
  hgrpStencilRef,
  hgrpStencilRole,
  hgrpSubsystem,
  hgrpSubsystemIncludes,
  hgrpTextureBindings,
  hgrpTextureWgslName,
  hgrpUndrawnReason,
  isAfterDistortionRenderQueue,
  packHGRPParams,
  unityGammaToLinear,
  validateHGRPContract,
  vector,
  WHITE,
} from '..';
import { hgrpStencilState } from '../../HGRPMaterialResources';
import { layoutUniformStruct } from '@renderer/material/uniformStruct';

// HGRPMaterialResources reads GPUShaderStage constants at module evaluation.
vi.hoisted(() => {
  Object.assign(globalThis, { GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 } });
});

// The uniform byte layout (param ledger, "uniform 布局速查"). Pinned so a reordered or
// removed field is a conscious change, not a drift. The ten static gates (use_diff_ramp,
// use_shadow_lut, ...) left the struct when they became permutation selectors (2026-09-02);
// the numeric gate eye_highlight stays (use_pantyhose left when the silk stockings became the
// static silkStockings, 2026-12-01). spec_bump_scale and
// sdf_rim_color were appended when the hair split-normal and SDF-mask hooks landed; metallic
// and the two _SDFRimColor off-scales with the shading-model rewrite (2026-09-03); the
// three _SilkStockings* fields with the silk-stockings implementation (2026-09-04); the
// vfx_* block with the character VFX layer, then the texture _ST vec4s and the fur_* block
// (2026-09-08).
const MATERIAL_PARAMS_F32_INDEX: Record<string, number> = {
  base_color: 0,
  rim_color: 4,
  alpha_cutoff: 8,
  shadow_color_brightness: 9,
  shadow_color_saturation: 10,
  bump_scale: 11,
  rim_intensity: 12,
  rim_width: 13,
  smoothness: 14,
  specular: 15,
  aniso_intensity: 16,
  matcap_normal_scale: 17,
  emission_color: 20,
  emission_brightness: 24,
  outline_width: 25,
  outline_color_brightness: 26,
  outline_color_saturation: 27,
  eye_highlight: 28,
  outline_offset_z: 29,
  matcap_color: 32,
  eye_highlight_color: 36,
  eye_scattering_color: 40,
  line_amount: 44,
  line_intensity: 45,
  line_range: 46,
  line_saturation: 47,
  line_value: 48,
  silk_specular_int: 49,
  silk_specular_value: 50,
  silk_aniso_direction: 51,
  aniso_value: 52,
  parallax_scale: 53,
  silk_color: 56,
  highlight_vector: 60,
  eye_tint_color: 64,
  hair_brow_mask_threshold: 68,
  spec_bump_scale: 69,
  sdf_rim_color: 72,
  metallic: 76,
  skin_rim_off_scale: 77,
  face_rim_off_scale: 78,
  object_frame_joint: 79,
  aniso_value2: 80,
  aniso_range2: 81,
  aniso_edge_fade: 82,
  aniso_dir_x: 83,
  aniso_color2: 84,
  line_map_st: 88,
  silk_min_affect: 92,
  silk_max_affect: 93,
  silk_spec_falloff: 94,
  vfx_color: 96,
  vfx_blend_tint: 100,
  vfx_fresnel_color: 104,
  vfx_special_param: 108,
  vfx_main_tex_st: 112,
  vfx_blend_tex_st: 116,
  vfx_color_intensity: 120,
  vfx_color_alpha: 121,
  vfx_main_uv_set: 122,
  vfx_main_tex_as_alpha: 123,
  vfx_blend_r_disturb: 124,
  vfx_fresnel_use_normal_map: 125,
  vfx_fresnel_bias: 126,
  vfx_fresnel_affect_opacity: 127,
  vfx_fresnel_power: 128,
  vfx_fresnel_flip: 129,
  vfx_dissolve_offset: 130,
  base_map_st: 132,
  fur_map_st: 136,
  fur_dye_map_st: 140,
  fur_length_intensity: 144,
  fur_ao: 145,
  fur_cutoff_start: 146,
  fur_cutoff_end: 147,
  fur_edge_fade: 148,
  fur_gravity_strength: 149,
  fur_tt_intensity: 150,
  fur_sharpen: 151,
  fur_noise: 152,
  fur_dir_map_enable: 153,
  fur_dye_intensity: 154,
  clear_coat_color: 156,
  clear_coat_smoothness: 160,
  clear_coat_metallic: 161,
  clear_coat_normal_mode: 162,
  anisotropy_color_additional: 164,
  anisotropy_direction_main: 168,
  anisotropy_direction_additional: 169,
  anisotropy_offset_additional: 170,
  anisotropy_intensity_multiplier: 171,
  anisotropy_use_geometry_tangent: 172,
  stylized_fresnel_color: 176,
  stylized_fresnel_noise_map_st: 180,
  stylized_fresnel_pow: 184,
  stylized_fresnel_hardness: 185,
  stylized_fresnel_bias: 186,
  stylized_fresnel_amount: 187,
  stylized_fresnel_invert: 188,
  stylized_fresnel_use_normal_map: 189,
  stylized_uv_set: 190,
  stylized_fresnel_noise_use_color: 191,
  stylized_fresnel_noise_speed: 192,
  stylized_noise_bias_scale: 193,
  stylized_noise_contrast: 194,
  stylized_fresnel_shadow: 195,
  stroke_map_st: 196,
  stroke_scale: 200,
  silk_dry_color: 204,
  silk_specular_min_at_min_wetness: 208,
  silk_advance: 209,
  parallax_color: 212,
  parallax_tex_st: 216,
  parallax_march_num: 220,
  parallax_use_normal: 221,
  extra_root_tint_color: 224,
  extra_depth_tint_color: 228,
  view_fade: 232,
  color_adjustment_blend: 236,
  color_adjustment: 240,
  color_adjustment_brightness: 241,
  color_adjustment_saturation: 242,
  color_adjustment_contrast: 243,
  back_face_normal_flip: 244,
  disable_rain_effect: 245,
  fur_strands: 246,
  fur_flow_base_strength: 247,
  dissolve_tex_st: 248,
  dissolve_emissive_color: 252,
  cut_off_direction: 256,
  dissolve_use_view_uv: 260,
  dissolve_edge_sharp: 261,
  dissolve_schedule_offset: 262,
  dissolve_emissive_edge: 263,
  dissolve_uv_set: 264,
  use_cut_off: 265,
  cut_off_pos_y: 266,
  use_dissolve: 267,
};

const VFX_PARAMS_F32_INDEX: Record<string, number> = {
  tint_color: 0,
  blend_tint: 4,
  fresnel_color: 8,
  main_uv_speed: 12,
  main_uv_weights: 16,
  main_uv_rotate: 20,
  main_st: 24,
  blend_uv_speed: 28,
  blend_uv_weights: 32,
  blend_uv_rotate: 36,
  blend_st: 40,
  mask_uv_speed: 44,
  mask_uv_weights: 48,
  mask_uv_rotate: 52,
  mask_st: 56,
  disturb_uv_speed: 60,
  disturb_uv_weights: 64,
  disturb_uv_rotate: 68,
  disturb_st: 72,
  near_fade: 76,
  disturb_intensity: 80,
  tint_intensity: 82,
  tint_alpha: 83,
  blend_mode: 84,
  use_blend: 85,
  use_disturb: 86,
  use_mask: 87,
  use_fresnel: 88,
  use_soft_blend: 89,
  use_near_fade: 90,
  use_main_as_alpha: 91,
  use_mask_as_alpha: 92,
  main_use_disturb: 93,
  blend_use_disturb: 94,
  mask_use_disturb: 95,
  bi_disturb: 96,
  disturb_is_normal: 97,
  fresnel_bias: 98,
  fresnel_power: 99,
  fresnel_flip: 100,
  fresnel_affect_opacity: 101,
  soft_distance: 102,
  soft_bias: 103,
  ignore_post_exposure: 104,
  screen_uv_use_depth: 105,
  local_pivot_space: 106,
  pos_y_as_screen_v: 107,
  // VFX_CHARACTER_DISSOLVE
  dissolve_tex_st: 108,
  dissolve_emissive_color: 112,
  cut_off_direction: 116,
  dissolve_use_view_uv: 120,
  dissolve_edge_sharp: 121,
  dissolve_schedule_offset: 122,
  dissolve_emissive_edge: 123,
  dissolve_uv_set: 124,
  use_cut_off: 125,
  cut_off_pos_y: 126,
  use_dissolve: 127,
  // the particle stream layout and the vertex color
  in_particle: 128,
  disable_vert_color: 129,
  blend_disable_vert_color: 130,
  vert_camera_offset: 131,
  normal_uv_speed: 132,
  normal_uv_weights: 136,
  normal_uv_rotate: 140,
  normal_st: 144,
  normal_scale: 148,
  emission_color: 152,
  emission_st: 156,
  offset_dir: 160,
  offset_speed: 164,
  offset_tex_st: 168,
  offset_intensity: 172,
  offset_switch_dir: 173,
  offset_uv_set: 174,
  bi_offset: 175,
  offset_mask_speed: 176,
  offset_mask_st: 180,
  offset_mask_power: 184,
};

function material(
  variant: HGRPShaderVariant,
  overrides: Partial<HGRPMaterialDescriptor> = {},
): HGRPMaterialDescriptor {
  return {
    materialType: 'hgrp',
    customShaderId: 'hgrp_npr_shader',
    materialKey: `hgrp_test_${variant}`,
    materialName: variant,
    variant,
    textures: {},
    samplers: {},
    textureSrgb: {},
    floats: {},
    colors: {},
    alphaMode: 'opaque',
    alphaCutoff: 0.5,
    cullMode: 'back',
    blendMode: 'straight',
    permutation: { variant, enabled: [] },
    enabled: true,
    ...overrides,
  };
}

const preset = (
  shader: string,
  floats: Record<string, number>,
  textures: Record<string, string> = {},
) => ({
  shader,
  textures,
  floats,
  ints: {},
  colors: {},
});

describe('uniformStruct layout', () => {
  it('follows WGSL uniform alignment and rounds the struct size up to its alignment', () => {
    const layout = layoutUniformStruct('T', [
      { name: 'a', type: 'f32' },
      { name: 'b', type: 'vec4' },
      { name: 'c', type: 'vec2' },
      { name: 'd', type: 'f32' },
    ]);
    expect(layout.fields.map((f) => f.offset)).toEqual([0, 16, 32, 40]);
    expect(layout.byteSize).toBe(48);
    expect(layout.wgsl).toContain('struct T {');
    expect(layout.wgsl).toContain('    b: vec4<f32>,');
  });

  it('rejects duplicate field names', () => {
    expect(() =>
      layoutUniformStruct('T', [
        { name: 'a', type: 'f32' },
        { name: 'a', type: 'f32' },
      ]),
    ).toThrow(/duplicate/);
  });
});

describe('HGRP material contract', () => {
  it('is self-consistent', () => {
    expect(() => validateHGRPContract()).not.toThrow();
  });

  it('keeps the HGRPMaterialParams byte layout (1072 bytes)', () => {
    expect(HGRP_MATERIAL_PARAMS_LAYOUT.byteSize).toBe(1072);
    const actual = Object.fromEntries(
      HGRP_MATERIAL_PARAMS_LAYOUT.fields.map((f) => [f.name, f.offset / 4]),
    );
    expect(actual).toEqual(MATERIAL_PARAMS_F32_INDEX);
  });

  it('keeps the HGRPOverlayShadowParams byte layout (32 bytes)', () => {
    expect(HGRP_OVERLAY_SHADOW_PARAMS_LAYOUT.byteSize).toBe(32);
    expect(
      Object.fromEntries(
        HGRP_OVERLAY_SHADOW_PARAMS_LAYOUT.fields.map((f) => [f.name, f.offset / 4]),
      ),
    ).toEqual({ base_color: 0, use_gray_as_alpha: 4 });
  });

  it('keeps the HGRPVfxParams byte layout (752 bytes)', () => {
    expect(HGRP_VFX_PARAMS_LAYOUT.byteSize).toBe(752);
    const actual = Object.fromEntries(
      HGRP_VFX_PARAMS_LAYOUT.fields.map((f) => [f.name, f.offset / 4]),
    );
    expect(actual).toEqual(VFX_PARAMS_F32_INDEX);
  });

  it('maps every variant to exactly one params struct', () => {
    for (const variant of Object.keys(HGRP_TEXTURE_SLOTS_BY_VARIANT) as HGRPShaderVariant[]) {
      const owners = HGRP_PARAMS_STRUCTS.filter((s) => s.variants.includes(variant));
      expect(owners).toHaveLength(1);
    }
    expect(hgrpParamsLayoutForVariant('CharacterNPR_Skin').structName).toBe('HGRPMaterialParams');
    expect(hgrpParamsLayoutForVariant('CharacterNPR_VFX').structName).toBe('HGRPVfxParams');
  });

  it('keeps no static gate in the uniform and every numeric gate in it', () => {
    for (const variant of Object.keys(HGRP_TEXTURE_SLOTS_BY_VARIANT) as HGRPShaderVariant[]) {
      const fieldKeys = new Set(
        hgrpParamsLayoutForVariant(variant).fields.flatMap((f) => f.params.map((p) => p.key)),
      );
      for (const subsystem of hgrpApplicableSubsystems(variant)) {
        expect(fieldKeys.has(subsystem.gate!), `${variant} ${subsystem.gate}`).toBe(false);
      }
    }
    const allKeys = new Set(
      HGRP_PARAMS_STRUCTS.flatMap((s) => s.fields.flatMap((f) => f.params.map((p) => p.key))),
    );
    expect(allKeys.has('_EyeHighLight')).toBe(true);
  });

  it('derives texture binding numbers: samplers at 1..2, the variant slots from 3', () => {
    const skin = hgrpAllTextureBindings('CharacterNPR_Skin');
    expect(skin.map((b) => [b.binding, b.slot])).toEqual([
      [3, '_BaseMap'],
      [4, '_DiffRampMap'],
      [5, '_BumpMap'],
      [6, '_ShadowLutTex'],
      [7, '_SDFLightmap'],
      [8, '_SDFMask'],
      [9, '_HighlightMap'],
      [10, '_EmotionMap'],
      [11, '_EmissionMap'],
      [12, '_StylizedFresnelNoiseMap'],
      [13, '_VFXSpecialMainTex'],
      [14, '_VFXSpecialBlendTex'],
      [15, '_DissolveTex'],
    ]);
    expect(hgrpAllTextureBindings('CharacterNPR_Eye').map((b) => b.binding)).toEqual([
      3, 4, 5, 6, 7, 8,
    ]);
    expect(hgrpAllTextureBindings('CharacterNPR_VFX').map((b) => b.slot)).toEqual([
      '_MainTex',
      '_BlendTex',
      '_DisturbTex1',
      '_MaskTex',
      '_DissolveTex',
      '_NormalMap',
      '_EmissionTex',
      '_OffsetTex',
      '_OffsetMaskTex',
    ]);
  });

  it("samples a texture in the export's color space, the slot's role where it is silent", () => {
    const skin = material('CharacterNPR_Skin');
    expect(hgrpSlotSrgb(skin, '_BaseMap')).toBe(true);
    expect(hgrpSlotSrgb(skin, '_BumpMap')).toBe(false);
    expect(hgrpSlotSrgb(material('CharacterNPR_OverlayShadow'), '_BaseMap')).toBe(false);
    const effect = material('VFXBaseV2', { textureSrgb: { _MaskTex: true, _MainTex: false } });
    expect(hgrpSlotSrgb(effect, '_MaskTex')).toBe(true);
    expect(hgrpSlotSrgb(effect, '_MainTex')).toBe(false);
  });

  it('binds only the enabled subsystems of a permutation, keeping the slot numbers', () => {
    const body: HGRPPermutation = {
      variant: 'CharacterNPR_Skin',
      enabled: ['ramp', 'shadowLut', 'normal'],
    };
    expect(hgrpTextureBindings(body).map((b) => [b.binding, b.slot])).toEqual([
      [3, '_BaseMap'],
      [4, '_DiffRampMap'],
      [5, '_BumpMap'],
      [6, '_ShadowLutTex'],
    ]);
    const iris: HGRPPermutation = { variant: 'CharacterNPR_Eye', enabled: ['ramp', 'eyeMatcap'] };
    expect(hgrpTextureBindings(iris).map((b) => [b.binding, b.slot])).toEqual([
      [3, '_BaseMap'],
      [4, '_DiffRampMap'],
      [5, '_MatcapTex'],
    ]);
    expect(
      hgrpTextureBindings({ variant: 'CharacterNPR', enabled: [] }).map((b) => b.slot),
    ).toEqual(['_BaseMap']);
    expect(
      hgrpTextureBindings({ variant: 'CharacterNPR_VFX', enabled: [] }).map((b) => b.binding),
    ).toEqual([3, 4, 5, 6]);
  });

  it('derives WGSL texture identifiers from slot names', () => {
    const names = Object.fromEntries(
      Object.keys(HGRP_TEXTURE_SLOTS).map((slot) => [slot, hgrpTextureWgslName(slot)]),
    );
    expect(names).toMatchObject({
      _BaseMap: 'base_map',
      _DiffRampMap: 'diff_ramp_map',
      _ShadowLutTex: 'shadow_lut_tex',
      _SDFLightmap: 'sdf_lightmap',
      _SDFMask: 'sdf_mask',
      _HairBrowMask: 'hair_brow_mask',
      _MetallicGlossMap: 'metallic_gloss_map',
      _MatcapTex: 'matcap_tex',
      _DisturbTex1: 'disturb_tex1',
    });
    expect(new Set(Object.values(names)).size).toBe(Object.keys(names).length);
  });

  it('exposes the calibration GUI schema (138 floats, 6 colors)', () => {
    expect(HGRP_TUNABLE_FLOATS.map((d) => d.key).sort()).toEqual(
      [
        '_UseGrayAsAlpha',
        '_UseDiffRampMap',
        '_ShadowColorBrightness',
        '_ShadowColorSaturation',
        '_UseShadowLutTex',
        '_UseBumpMap',
        '_BumpScale',
        '_UseSDFLightmap',
        '_SkinRimOffScale',
        '_FaceRimOffScale',
        '_EnableVFXColorAdjustment',
        '_ColorAdjustmentBrightness',
        '_ColorAdjustmentSaturation',
        '_ColorAdjustmentContrast',
        '_BackFaceNormalFlip',
        '_DisableRainEffectOnMaterial',
        '_UseSpecRampMap',
        '_Smoothness',
        '_Specular',
        '_Metallic',
        '_UseMetallicGlossMap',
        '_ClearCoat',
        '_ClearCoatSmoothness',
        '_ClearCoatMetallic',
        '_ClearCoatNormalMode',
        '_UseAnisotropy',
        '_AnisotropyDirectionMain',
        '_AnisotropyDirectionAdditional',
        '_AnisotropyOffsetAdditional',
        '_AnisotropyIntensityMultiplier',
        '_AnisotropyUseGeometryTangent',
        '_EnableStylizedFresnel',
        '_StylizedFresnelPow',
        '_StylizedFresnelHardness',
        '_StylizedFresnelBias',
        '_StylizedFresnelAmount',
        '_StylizedFresnelInvert',
        '_StylizedFresnelUseNormalMap',
        '_StylizedFresnelNoiseUseColor',
        '_StylizedNoiseBiasScale',
        '_StylizedNoiseContrast',
        '_StylizedFresnelShadow',
        '_StrokeOn',
        '_StrokeScale',
        '_UseParallax',
        '_ParallaxMarchNum',
        '_ParallaxUseNormal',
        '_SequenceUseNormal',
        '_UseMatcap',
        '_UseUV2Color',
        '_ViewFade',
        '_UseEmission',
        '_EmissionBrightness',
        '_EnableCharacterVFX',
        '_VFXColorIntensity',
        '_VFXColorAlpha',
        '_VFXFresnelBias',
        '_VFXFresnelAffectOpacity',
        '_VFXFresnelPower',
        '_VFXFresnelFlip',
        '_SpecialDissolveScheduleOffset',
        '_UseCharacterFur',
        '_FurLengthIntensity',
        '_FurAO',
        '_FurCutoffStart',
        '_FurCutoffEnd',
        '_FurEdgeFade',
        '_FurGravityStrength',
        '_FurTTIntensity',
        '_FurSharpen',
        '_FurNoise',
        '_FurDyeEnable',
        '_FurDyeIntensity',
        '_EnableOutline',
        '_OutlineWidth',
        '_OutlineColorBrightness',
        '_OutlineColorSaturation',
        '_OutlineOffsetZ',
        '_AnisotropyIntensity',
        '_AnisotropyValue',
        '_AnisotropyValue2',
        '_AnisotropyRange2',
        '_AnisotropyEdgeFade',
        '_AnisotropyDirX',
        '_UseLineMap',
        '_LineAmount',
        '_LineIntensity',
        '_LineRange',
        '_LineSaturation',
        '_LineValue',
        '_UseSpecBumpMap',
        '_SpecBumpScale',
        '_FaceHighlightMap',
        '_MatcapNormalScale',
        '_EyeHighLight',
        '_ParallaxScale',
        '_SilkStockings',
        '_SilkStockingsSpecularInt',
        '_SilkStockingsSpecularValue',
        '_SilkStockingsAnisoDirection',
        '_SilkStockingsMinAffect',
        '_SilkStockingsMaxAffect',
        '_SilkStockingsSpecularFalloff',
        '_SilkStockingsSpecularMinAtMinWetness',
        '_SilkStockingsAdvance',
        '_DrawUnderBrow',
        '_HairBrowMaskThreshold',
        '_UseSampleTex0',
        '_UseSampleTex1',
        '_UseSampleTex2',
        '_UseSampleTex3',
        '_UseSampleTex4',
        '_UseSampleTex5',
        '_UseSoftBlend',
        '_UseBright',
        '_UseFog',
        '_UseLighting',
        '_UseSubsurface',
        '_UseFresnel',
        '_UseEdgeColor',
        '_UseSaturation',
        '_EnableDetailMap',
        '_UsePolarUV',
        '_UseScreenUV',
        '_UseVertexOffset',
        '_UseVertexOffsetMask',
        '_UseWeightTex',
        '_UseNormalBlend',
        '_DissolveTexChannel',
        '_UseMain2',
        '_UseMask',
        '_UseBlend',
        '_UseDissolve',
        '_UseRBOffset',
        '_UseRGBOffset',
        '_EnableNormalMap',
        '_UseDisturb',
        '_EnableParallaxMap',
        '_UseCutOff',
      ].sort(),
    );
    expect(HGRP_TUNABLE_COLORS.map((d) => d.key).sort()).toEqual(
      [
        '_BaseColor',
        '_AnisotropyColor2',
        '_EmissionColor',
        '_MatcapColor',
        '_SilkStockingsColor',
        '_SDFRimColor',
      ].sort(),
    );
    const lineAmount = HGRP_TUNABLE_FLOATS.find((d) => d.key === '_LineAmount')!;
    expect(lineAmount).toEqual({
      key: '_LineAmount',
      subsystem: 'hairLines',
      default: 300,
      min: 0,
      max: 600,
      step: 1,
    });
    const gate = HGRP_TUNABLE_FLOATS.find((d) => d.key === '_UseBumpMap')!;
    expect(gate).toEqual({
      key: '_UseBumpMap',
      subsystem: 'normal',
      gate: true,
      default: 0,
      min: 0,
      max: 1,
      step: 1,
    });
  });
});

describe('material tunables (the calibration GUI filter)', () => {
  const keys = (m: HGRPMaterialDescriptor) => ({
    floats: hgrpMaterialTunables(m).floats.map((d) => d.key),
    colors: hgrpMaterialTunables(m).colors.map((d) => d.key),
  });

  it("shows a static subsystem's params only while its permutation carries it", () => {
    const m = material('CharacterNPR', {
      textures: { _BaseMap: 'b', _FurDirMap: 'd' },
      floats: { _UseCharacterFur: 0, _FurLengthIntensity: 1.78, _FurCutoffEnd: 0.394 },
    });
    hgrpRefreshPermutation(m);
    expect(keys(m).floats).toEqual(['_UseCharacterFur']);
    m.floats._UseCharacterFur = 1;
    hgrpRefreshPermutation(m);
    expect(keys(m).floats).toEqual(['_UseCharacterFur', '_FurLengthIntensity', '_FurCutoffEnd']);
  });

  it('offers a static gate only where flipping it can take effect', () => {
    // The normal map has no stand-in: without _BumpMap the gate would resolve to nothing.
    const noMap = material('CharacterNPR', { floats: { _UseBumpMap: 0, _BumpScale: 1 } });
    hgrpRefreshPermutation(noMap);
    expect(keys(noMap).floats).toEqual([]);
    const withMap = material('CharacterNPR', {
      textures: { _BumpMap: 'n' },
      floats: { _UseBumpMap: 0, _BumpScale: 1 },
    });
    hgrpRefreshPermutation(withMap);
    expect(keys(withMap).floats).toEqual(['_UseBumpMap']);
    // The fur does not apply to the hair variant at all: neither gate nor params.
    const hair = material('CharacterNPR_Hair', {
      textures: { _FurDirMap: 'd' },
      floats: { _UseCharacterFur: 1, _FurLengthIntensity: 1 },
    });
    hgrpRefreshPermutation(hair);
    expect(keys(hair).floats).toEqual([]);
  });

  it('reads a draw-list gate off the preset value and lists a numeric gate', () => {
    const m = material('CharacterNPR', {
      floats: { _EnableOutline: 0, _OutlineWidth: 1 },
      colors: { _BaseColor: [1, 1, 1, 1] },
    });
    expect(keys(m)).toEqual({ floats: ['_EnableOutline'], colors: ['_BaseColor'] });
    m.floats._EnableOutline = 1;
    expect(keys(m)).toEqual({
      floats: ['_EnableOutline', '_OutlineWidth'],
      colors: ['_BaseColor'],
    });
    const eye = material('CharacterNPR_Eye', { floats: { _EyeHighLight: 0 } });
    expect(keys(eye).floats).toContain('_EyeHighLight');
  });

  it('never shows a key the preset lacks', () => {
    const m = material('CharacterNPR', {
      textures: { _FurDirMap: 'd' },
      floats: { _UseCharacterFur: 1 },
    });
    hgrpRefreshPermutation(m);
    expect(keys(m)).toEqual({ floats: ['_UseCharacterFur'], colors: [] });
  });
});

describe('permutations', () => {
  it('lists the static subsystems that apply to each variant from the slot tables', () => {
    const ids = (variant: HGRPShaderVariant) => hgrpApplicableSubsystems(variant).map((s) => s.id);
    expect(ids('CharacterNPR')).toEqual([
      'ramp',
      'shadowLut',
      'normal',
      'spec',
      'metallicGloss',
      'clearCoat',
      'anisotropy',
      'stylizedFresnel',
      'parallax',
      'matcapReflection',
      'uv2Color',
      'emission',
      'vfxSpecial',
      'fur',
      'furDye',
      'silkStockings',
      'characterDissolve',
    ]);
    expect(ids('CharacterNPR_Eye')).toEqual([
      'ramp',
      'shadowLut',
      'emission',
      'eyeMatcap',
      'characterDissolve',
    ]);
    expect(ids('CharacterNPR_Hair')).toContain('browThrough');
    expect(ids('CharacterNPR_VFX')).toEqual([
      'vfxNormalMap',
      'vfxEmission',
      'vfxVertexOffset',
      'vfxVertexOffsetMask',
      'characterDissolve',
    ]);
    expect(ids('VFXBaseV2')).toEqual([
      'sampleTex0',
      'sampleTex1',
      'sampleTex2',
      'sampleTex3',
      'sampleTex4',
      'sampleTex5',
      'softBlend',
      'fresnel',
      'edgeColor',
      'polarUv',
      'screenUv',
      'vertexOffset',
      'vertexOffsetMask',
      'houdiniVat',
      'houdiniVatRigid',
      'houdiniVatFluid',
      'houdiniVatParticle',
      'vfxFog',
      'vfxLighting',
      'vfxBright',
    ]);
    // outline's mask lives in the outline pass's private layout: never in a permutation
    for (const variant of Object.keys(HGRP_TEXTURE_SLOTS_BY_VARIANT) as HGRPShaderVariant[]) {
      expect(ids(variant)).not.toContain('outline');
    }
  });

  it('enables a subsystem when its gate is on and its textures are present', () => {
    const { permutation, dropped } = hgrpResolvePermutation(
      'CharacterNPR_Skin',
      { _UseDiffRampMap: 1, _UseShadowLutTex: 1, _UseBumpMap: 1, _UseSDFLightmap: 0 },
      { _BaseMap: 'b', _DiffRampMap: 'r', _ShadowLutTex: 'l', _BumpMap: 'n', _SDFLightmap: 's' },
    );
    expect(permutation.enabled).toEqual(['ramp', 'shadowLut', 'normal']);
    expect(dropped).toEqual([]);
  });

  it('keeps a subsystem on when the only textures missing are slots with a declared stand-in', () => {
    // The authored Properties defaults: Laevatian's ember materials set the blend map only, the
    // main map falls back to white (no pattern, coverage 1) and binds the default white texture.
    const { permutation, dropped } = hgrpResolvePermutation(
      'CharacterNPR',
      { _EnableCharacterVFX: 1 },
      { _BaseMap: 'b', _VFXSpecialBlendTex: 'm' },
    );
    expect(permutation.enabled).toEqual(['vfxSpecial']);
    expect(dropped).toEqual([]);
    const bindings = hgrpTextureBindings(permutation);
    expect(bindings.find((tex) => tex.slot === '_VFXSpecialMainTex')?.unset).toBe('white');
    expect(bindings.find((tex) => tex.slot === '_VFXSpecialBlendTex')?.unset).toBe('black');
    expect(bindings.find((tex) => tex.slot === '_BaseMap')?.unset).toBeUndefined();
  });

  it('leaves a subsystem off, and reports it, when its gate is on but a texture is missing', () => {
    const { permutation, dropped } = hgrpResolvePermutation(
      'CharacterNPR_Hair',
      { _UseDiffRampMap: 1, _UseBumpMap: 1, _UseLineMap: 1, _DrawUnderBrow: 1 },
      { _DiffRampMap: 'r', _LineMap: 'l' },
    );
    expect(permutation.enabled).toEqual(['ramp', 'hairLines']);
    expect(dropped).toEqual([
      { subsystem: 'normal', gate: '_UseBumpMap', missing: ['_BumpMap'] },
      { subsystem: 'browThrough', gate: '_DrawUnderBrow', missing: ['_HairBrowMask'] },
    ]);
  });

  it('reads hair normals from _BumpMap, or from _SplitNormalMap once _SPECULAR_NORMALMAP supersedes it', () => {
    const bumpOnly = hgrpResolvePermutation(
      'CharacterNPR_Hair',
      { _UseBumpMap: 1 },
      { _BumpMap: 'n' },
    );
    expect(bumpOnly.permutation.enabled).toEqual(['normal']);
    expect(hgrpTextureBindings(bumpOnly.permutation).map((tex) => tex.slot)).toContain('_BumpMap');

    // The split map supersedes _BumpMap, present or not: neither bound nor reported missing
    const split = hgrpResolvePermutation(
      'CharacterNPR_Hair',
      { _UseBumpMap: 1, _UseSpecBumpMap: 1 },
      { _SplitNormalMap: 's' },
    );
    expect(split.permutation.enabled).toEqual(['hairSplitNormal']);
    expect(split.dropped).toEqual([]);
    const slots = hgrpTextureBindings(split.permutation).map((tex) => tex.slot);
    expect(slots).toContain('_SplitNormalMap');
    expect(slots).not.toContain('_BumpMap');
  });

  it('enables a keyword-only subsystem from the material keywords (VFX_CHARACTER_DISSOLVE)', () => {
    for (const variant of [
      'CharacterNPR',
      'CharacterNPR_Skin',
      'CharacterNPR_Hair',
      'CharacterNPR_Eye',
    ] as const) {
      const off = hgrpResolvePermutation(variant, {}, {});
      expect(off.permutation.enabled).not.toContain('characterDissolve');
      // No texture needed: the noise slot stands in white, as the shader's Properties say
      const on = hgrpResolvePermutation(variant, {}, {}, ['VFX_CHARACTER_DISSOLVE']);
      expect(on.permutation.enabled).toEqual(['characterDissolve']);
      expect(on.dropped).toEqual([]);
    }
    expect(
      hgrpPermutationShaderId(
        hgrpResolvePermutation('CharacterNPR', { _UseDiffRampMap: 1 }, {}, [
          'VFX_CHARACTER_DISSOLVE',
        ]).permutation,
      ),
    ).toBe('hgrp_npr_shader+ramp+characterDissolve');
    // Not a VFX variant's keyword, and no float switches it
    expect(
      hgrpResolvePermutation('VFXBaseV2', {}, {}, ['VFX_CHARACTER_DISSOLVE']).permutation.enabled,
    ).toEqual([]);
  });

  it('ignores gates of subsystems the variant does not bind', () => {
    const { permutation } = hgrpResolvePermutation(
      'CharacterNPR_Eye',
      { _UseBumpMap: 1, _UseSDFLightmap: 1, _UseMatcap: 1 },
      { _BumpMap: 'n', _SDFLightmap: 's', _SDFMask: 'm', _MatcapTex: 'm' },
    );
    expect(permutation.enabled).toEqual(['eyeMatcap']);
  });

  it('serializes to a canonical shader id and parses it back', () => {
    const face: HGRPPermutation = {
      variant: 'CharacterNPR_Skin',
      enabled: ['ramp', 'shadowLut', 'normal', 'sdf', 'skinHighlight', 'emotion'],
    };
    const id = hgrpPermutationShaderId(face);
    expect(id).toBe('hgrp_skin_shader+ramp+shadowLut+normal+sdf+skinHighlight+emotion');
    expect(hgrpPermutationForShaderId(id)).toEqual(face);
    expect(hgrpPermutationShaderId({ variant: 'CharacterNPR_VFX', enabled: [] })).toBe(
      'hgrp_vfx_shader',
    );
    expect(hgrpPermutationForShaderId('hgrp_vfx_shader')).toEqual({
      variant: 'CharacterNPR_VFX',
      enabled: [],
    });
    expect(() => hgrpPermutationForShaderId('hgrp_skin_shader+normal+ramp')).toThrow(/order/);
    expect(() => hgrpPermutationForShaderId('hgrp_skin_shader+ramp+ramp')).toThrow(/order/);
    expect(() => hgrpPermutationForShaderId('hgrp_skin_shader+eyeMatcap')).toThrow(
      /does not apply/,
    );
    expect(() => hgrpPermutationForShaderId('hgrp_outline_shader')).toThrow(/Unknown/);
  });

  it('resolves the permutation in the preset factory and writes it into customShaderId', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const iris = createHGRPMaterialFromPreset(
      'c',
      'iris',
      preset(
        'HGRP/CharacterNPR_Eye',
        { _EyeHighLight: 1, _UseDiffRampMap: 1, _UseMatcap: 1 },
        { _BaseMap: 'b', _DiffRampMap: 'r', _MatcapTex: 'm' },
      ),
      (file) => file,
    );
    expect(iris.permutation).toEqual({
      variant: 'CharacterNPR_Eye',
      enabled: ['ramp', 'eyeMatcap'],
    });
    expect(iris.customShaderId).toBe('hgrp_eye_shader+ramp+eyeMatcap');
    expect(warn).not.toHaveBeenCalled();

    const hair = createHGRPMaterialFromPreset(
      'c',
      'hair',
      preset('HGRP/CharacterNPR_Hair', { _UseLineMap: 1 }, { _BaseMap: 'b' }),
      (file) => file,
    );
    expect(hair.customShaderId).toBe('hgrp_hair_shader');
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/hair: .*hairLines \(_UseLineMap on, no _LineMap\)/),
    );

    const fill = createDefaultHGRPMaterial('c', 'shell');
    expect(fill.customShaderId).toBe('hgrp_npr_shader');
    expect(fill.permutation.enabled).toEqual([]);
    warn.mockRestore();
  });

  it("gives a preset OverlayShadow shell the shader's own multiply blend and its stencil gate", () => {
    const shell = createHGRPMaterialFromPreset(
      'c',
      'eye_shadow_shell',
      preset(
        'HGRP/CharacterNPR_OverlayShadow',
        { _UseGrayAsAlpha: 1, _ShadowOverIris: 4 },
        { _BaseMap: 'eye_shadow_mask.png' },
      ),
      (file) => file,
    );
    expect(shell.variant).toBe('CharacterNPR_OverlayShadow');
    expect(shell.customShaderId).toBe('hgrp_overlay_shadow_shader');
    expect(shell.textures._BaseMap).toBe('eye_shadow_mask.png');
    expect(shell.alphaMode).toBe('blend');
    expect(shell.blendMode).toBe('multiply');
    expect(hgrpStencilRole(shell)).toBe('gate');
    expect(hgrpStencilRef(shell)).toBe(4);
    const iris = createHGRPMaterialFromPreset(
      'c',
      'M_eyeshadow_common_03',
      preset('HGRP/CharacterNPR_OverlayShadow', { _ShadowOverIris: 20 }, {}),
      (file) => file,
    );
    expect(hgrpStencilRef(iris)).toBe(20);
  });

  it('assigns the stencil groups of the HGRP prepass: eye stamps 52, body and hair 36, blend none; the under-brow strands yield with _HairStencilRef', () => {
    const brow = material('CharacterNPR_Eye', { floats: { _PreZStencilRefOption: 52 } });
    expect(hgrpStencilRole(brow)).toBe('stamp');
    expect(hgrpStencilRef(brow)).toBe(52);
    const cloth = material('CharacterNPR');
    expect(hgrpStencilRole(cloth)).toBe('stamp');
    expect(hgrpStencilRef(cloth)).toBe(36);
    const hair = material('CharacterNPR_Hair', { floats: { _HairStencilRef: 36 } });
    expect(hgrpStencilRole(hair)).toBe('stamp');
    expect(hgrpStencilRef(hair)).toBe(36);
    expect(hgrpHairYieldRef(hair)).toBe(36);
    expect(
      hgrpHairYieldRef(material('CharacterNPR_Hair', { floats: { _HairStencilRef: 52 } })),
    ).toBe(52);
    const glass = material('CharacterNPR', { alphaMode: 'blend' });
    expect(hgrpStencilRole(glass)).toBe('none');

    // Transparent VFX shaders clear the character bloom stencil bit when depth passes
    for (const variant of [
      'VFXBaseV2',
      'VFXCaptureMesh',
      'VFXRefract',
      'VFXRadialBlur',
      'VFXWater',
      'VFXIce',
      'CharacterNPR_VFX',
    ] as const) {
      const fx = material(variant, { alphaMode: 'blend' });
      expect(hgrpStencilRole(fx), variant).toBe('vfxClear');
      expect(hgrpStencilRef(fx), variant).toBe(0);
    }
    expect(hgrpStencilRole(material('VFXBaseV2', { alphaMode: 'opaque' }))).toBe('vfxClear');
    const depthOnly = createHGRPMaterialFromPreset(
      'fx',
      'depthOnly',
      { ...preset(HGRP_TRANSPARENT_DEPTH_ONLY_SHADER, { _ZWrite: 0, _ZTest: 4 }), renderQueue: 3000 },
      (file) => file,
    );
    expect(hgrpStencilRole(depthOnly)).toBe('none');
    expect(hgrpStencilState('vfxClear')).toEqual({
      stencilFront: { compare: 'always', passOp: 'zero', depthFailOp: 'keep', failOp: 'keep' },
      stencilBack: { compare: 'always', passOp: 'zero', depthFailOp: 'keep', failOp: 'keep' },
      stencilWriteMask: 0xff,
    });
  });

  it('re-resolves after a gate edit (the calibration GUI path)', () => {
    const m = material('CharacterNPR', {
      textures: { _BaseMap: 'b', _EmissionMap: 'e' },
      floats: { _UseEmission: 0 },
    });
    hgrpRefreshPermutation(m);
    expect(m.customShaderId).toBe('hgrp_npr_shader');
    m.floats._UseEmission = 1;
    hgrpRefreshPermutation(m);
    expect(m.customShaderId).toBe('hgrp_npr_shader+emission');
    expect(m.permutation.enabled).toEqual(['emission']);
  });
});

describe('generated WGSL', () => {
  const lookup = (path: string) => `fn ${path}`;

  it('generates one struct fragment per params struct', () => {
    expect(hgrpGeneratedFragment(HGRP_MATERIAL_PARAMS_LAYOUT.fragmentPath, lookup)).toContain(
      'struct HGRPMaterialParams {',
    );
    expect(hgrpGeneratedFragment(HGRP_VFX_PARAMS_LAYOUT.fragmentPath, lookup)).toContain(
      'struct HGRPVfxParams {',
    );
    expect(hgrpGeneratedFragment('generated/other.wgsl', lookup)).toBeUndefined();
    expect(hgrpGeneratedFragment('lighting/hgrp_npr.wgsl', lookup)).toBeUndefined();
  });

  it('declares only the permutation slots in its group-2 fragment', () => {
    const iris: HGRPPermutation = { variant: 'CharacterNPR_Eye', enabled: ['ramp', 'eyeMatcap'] };
    const path = hgrpGroup2BindingsFragment(iris);
    expect(path).toBe('generated/hgrp_group2_hgrp_eye_shader+ramp+eyeMatcap.wgsl');
    const eye = hgrpGeneratedFragment(path, lookup)!;
    expect(eye).toContain('@group(2) @binding(0) var<uniform> hgrp_material: HGRPMaterialParams;');
    expect(eye).toContain('@group(2) @binding(1) var base_sampler: sampler;');
    expect(eye).toContain('@group(2) @binding(2) var ramp_sampler: sampler;');
    expect(eye).toContain('@group(2) @binding(3) var base_map: texture_2d<f32>;');
    expect(eye).toContain('@group(2) @binding(4) var diff_ramp_map: texture_2d<f32>;');
    expect(eye).toContain('@group(2) @binding(5) var matcap_tex: texture_2d<f32>;');
    expect(eye).not.toContain('shadow_lut_tex');

    const vfx = hgrpGeneratedFragment(
      hgrpGroup2BindingsFragment({ variant: 'CharacterNPR_VFX', enabled: [] }),
      lookup,
    )!;
    expect(vfx).toContain('@group(2) @binding(0) var<uniform> hgrp_vfx: HGRPVfxParams;');
    expect(vfx).toContain('@group(2) @binding(6) var mask_tex: texture_2d<f32>;');
    expect(vfx).not.toContain('base_map');
  });

  it('generates the debug view over the permutation slots by registry slot id', () => {
    const iris: HGRPPermutation = { variant: 'CharacterNPR_Eye', enabled: ['ramp', 'eyeMatcap'] };
    const path = hgrpDebugViewFragment(iris);
    expect(path).toBe('generated/hgrp_debug_hgrp_eye_shader+ramp+eyeMatcap.wgsl');
    const view = hgrpGeneratedFragment(path, lookup)!;
    expect(view).toContain('fn hgrp_debug_view(shaded: vec4<f32>, uv0: vec2<f32>) -> vec4<f32>');
    expect(view).toContain(`case ${hgrpDebugSlotId('_BaseMap')}: { // _BaseMap`);
    expect(view).toContain(`case ${hgrpDebugSlotId('_MatcapTex')}: { // _MatcapTex`);
    expect(view).not.toContain('shadow_lut_tex');
    expect(hgrpDebugSlotId('_BaseMap')).toBe(0);
    expect(() => hgrpDebugSlotId('_Nothing')).toThrow(/unregistered/);
  });

  it('copies the hook signature into the off-stub', () => {
    const emission = hgrpSubsystem('emission');
    const stub = hgrpOffStubWgsl(
      emission,
      '// comment\nfn hgrp_emission(uv0: vec2<f32>) -> vec3<f32> {\n    return vec3<f32>(1.0);\n}\n',
    );
    expect(stub).toContain('fn hgrp_emission(uv0: vec2<f32>) -> vec3<f32> {');
    expect(stub).toContain('return vec3<f32>(0.0);');
    expect(stub).not.toContain('emission_map');

    const normal = hgrpSubsystem('normal');
    const multiline = hgrpOffStubWgsl(
      normal,
      'fn hgrp_shading_normal(\n    world_normal: vec3<f32>,\n    uv: vec2<f32>,\n) -> vec3<f32> {\n    return world_normal;\n}',
    );
    expect(multiline).toContain(
      'fn hgrp_shading_normal(\n    world_normal: vec3<f32>,\n    uv: vec2<f32>,\n) -> vec3<f32> {',
    );
    expect(multiline).toContain('return normalize(world_normal);');

    expect(() => hgrpOffStubWgsl(emission, 'fn other() -> f32 { return 0.0; }')).toThrow(
      /exactly once/,
    );
    expect(() => hgrpGeneratedFragment(hgrpOffStubFragment('emission'), () => undefined)).toThrow(
      /not registered/,
    );
    expect(() => hgrpGeneratedFragment(hgrpOffStubFragment('emotion'), lookup)).toThrow(/no hook/);
  });

  it('selects the hook include or the off-stub per static subsystem', () => {
    const includes = hgrpSubsystemIncludes({
      variant: 'CharacterNPR_Skin',
      enabled: ['ramp', 'shadowLut', 'normal'],
    });
    expect(includes).toContain('lighting/hgrp/ramp.wgsl');
    expect(includes).toContain('lighting/hgrp/normal.wgsl');
    expect(includes).toContain(hgrpOffStubFragment('sdf'));
    expect(includes).toContain(hgrpOffStubFragment('emission'));
    expect(includes).not.toContain(hgrpOffStubFragment('ramp'));
    // hook-less static subsystems (emotion, outline) add nothing
    expect(includes.some((p) => p.includes('emotion'))).toBe(false);
    // the CharacterNPR core's hooks only: another family's never enter its modules
    expect(includes).not.toContain(hgrpOffStubFragment('sampleTex0'));
    const vfxBase = new Set(hgrpApplicableSubsystems('VFXBaseV2'));
    const nprFamily = new Set(
      (
        ['CharacterNPR', 'CharacterNPR_Skin', 'CharacterNPR_Hair', 'CharacterNPR_Eye'] as const
      ).flatMap((variant) => hgrpApplicableSubsystems(variant)),
    );
    const npr = HGRP_STATIC_SUBSYSTEMS.filter((s) => s.wgsl && nprFamily.has(s));
    expect(includes).toHaveLength(npr.length);
    expect(hgrpSubsystemIncludes({ variant: 'VFXBaseV2', enabled: ['sampleTex0'] })).toEqual(
      [...vfxBase]
        .filter((s) => s.wgsl)
        .map((s) =>
          s.id === 'sampleTex0'
            ? 'lighting/hgrp/vfxbase_sample_tex0.wgsl'
            : hgrpOffStubFragment(s.id),
        ),
    );
  });
});

describe('object frame', () => {
  it('gives an SDF material the head joint by name and leaves other materials in the model frame', () => {
    const face = createHGRPMaterialFromPreset(
      'c',
      'face',
      preset(
        'HGRP/CharacterNPR_Skin',
        { _UseSDFLightmap: 1 },
        { _SDFLightmap: 'sdf.png', _SDFMask: 'cm.png' },
      ),
      (file) => file,
    );
    const body = createHGRPMaterialFromPreset(
      'c',
      'body',
      preset('HGRP/CharacterNPR_Skin', {}),
      (file) => file,
    );
    const joints = ['pelvis', 'neck', 'head', 'head_up'];
    const hair = createHGRPMaterialFromPreset(
      'c',
      'hair',
      preset('HGRP/CharacterNPR_Hair', {}),
      (file) => file,
    );
    hgrpResolveObjectFrame(face, joints, 'head');
    hgrpResolveObjectFrame(body, joints, 'head');
    hgrpResolveObjectFrame(hair, joints, 'head');
    expect(face.objectFrameJoint).toBe(2);
    expect(hair.objectFrameJoint).toBe(2);
    expect(body.objectFrameJoint).toBeUndefined();
    expect(
      packHGRPParams(HGRP_MATERIAL_PARAMS_LAYOUT, face)[
        MATERIAL_PARAMS_F32_INDEX.object_frame_joint
      ],
    ).toBe(2);
    expect(
      packHGRPParams(HGRP_MATERIAL_PARAMS_LAYOUT, body)[
        MATERIAL_PARAMS_F32_INDEX.object_frame_joint
      ],
    ).toBe(-1);

    const noHead = createHGRPMaterialFromPreset(
      'c',
      'face2',
      preset(
        'HGRP/CharacterNPR_Skin',
        { _UseSDFLightmap: 1 },
        { _SDFLightmap: 'sdf.png', _SDFMask: 'cm.png' },
      ),
      (file) => file,
    );
    hgrpResolveObjectFrame(noHead, ['pelvis'], 'head');
    expect(noHead.objectFrameJoint).toBeUndefined();
  });
});

describe('eye layer role', () => {
  it('is derived from the catchlight gate, not from the matcap texture', () => {
    const iris = createHGRPMaterialFromPreset(
      'c',
      'iris',
      preset('HGRP/CharacterNPR_Eye', { _EyeHighLight: 1, _UseMatcap: 0 }),
      (file) => file,
    );
    const brow = createHGRPMaterialFromPreset(
      'c',
      'brow',
      preset('HGRP/CharacterNPR_Eye', { _EyeHighLight: 0, _UseMatcap: 0 }),
      (file) => file,
    );
    const cloth = createHGRPMaterialFromPreset(
      'c',
      'cloth',
      preset('HGRP/CharacterNPR', { _EyeHighLight: 1 }),
      (file) => file,
    );
    expect(iris.eyeLayer).toBe('iris');
    expect(brow.eyeLayer).toBe('brow');
    expect(cloth.eyeLayer).toBeUndefined();
  });
});

describe('packHGRPParams', () => {
  it('packs defaults when a preset omits every key', () => {
    const packed = packHGRPParams(HGRP_MATERIAL_PARAMS_LAYOUT, material('CharacterNPR'));
    expect(packed).toHaveLength(268);
    expect(Array.from(packed.subarray(0, 8))).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
    expect(packed[MATERIAL_PARAMS_F32_INDEX.rim_width]).toBeCloseTo(0.35);
    expect(packed[MATERIAL_PARAMS_F32_INDEX.line_amount]).toBe(300);
    expect(packed[MATERIAL_PARAMS_F32_INDEX.aniso_value]).toBeCloseTo(0.35);
    expect(packed[MATERIAL_PARAMS_F32_INDEX.alpha_cutoff]).toBe(0);
  });

  it('applies the composite rules: hair tint, alpha clip; the SDF tint color and its off-scales have their own fields', () => {
    const packed = packHGRPParams(
      HGRP_MATERIAL_PARAMS_LAYOUT,
      material('CharacterNPR_Skin', {
        alphaMode: 'mask',
        alphaCutoff: 0.42,
        floats: {
          _ColorAdjustmentRimIntensity: 4,
          _SkinRimOff: 1,
          _SkinRimOffScale: 0.25,
          _FaceRimOffScale: 0.5,
        },
        colors: {
          _BaseColor: [0.5, 1, 1, 0.8],
          _HairBaseTintColor: [2, 0.5, 1, 0],
          _SDFRimColor: [0.65, 0.4, 0.42, 1],
          _ColorAdjustmentRimColor: [1, 1, 1, 1],
        },
      }),
    );
    // Stored colors are sRGB (the Unity inspector's values); the buffer holds them decoded,
    // alpha untouched, and the hair tint multiplies after decoding like the shader's own math.
    const g2l = unityGammaToLinear;
    expect(Array.from(packed.subarray(0, 4)).map((v) => +v.toFixed(3))).toEqual(
      [g2l(0.5) * g2l(2), g2l(1) * g2l(0.5), 1, 0.8].map((v) => +v.toFixed(3)),
    );
    expect(Array.from(packed.subarray(4, 8))).toEqual([1, 1, 1, 1]);
    const sdfRim = MATERIAL_PARAMS_F32_INDEX.sdf_rim_color;
    expect(Array.from(packed.subarray(sdfRim, sdfRim + 4)).map((v) => +v.toFixed(3))).toEqual(
      [g2l(0.65), g2l(0.4), g2l(0.42), 1].map((v) => +v.toFixed(3)),
    );
    expect(packed[MATERIAL_PARAMS_F32_INDEX.alpha_cutoff]).toBeCloseTo(0.42);
    expect(packed[MATERIAL_PARAMS_F32_INDEX.rim_intensity]).toBe(4);
    expect(packed[MATERIAL_PARAMS_F32_INDEX.skin_rim_off_scale]).toBeCloseTo(0.25);
    expect(packed[MATERIAL_PARAMS_F32_INDEX.face_rim_off_scale]).toBeCloseTo(0.5);
  });

  it('decodes stored colors per the Unity color-space rule and leaves vectors and [HDR] colors alone', () => {
    // Mathf.GammaToLinearSpace: sRGB curve below 1, pow 2.2 above it (an HDR [Gamma] tint)
    expect(unityGammaToLinear(0.04045)).toBeCloseTo(0.04045 / 12.92, 6);
    expect(unityGammaToLinear(0.5)).toBeCloseTo(0.214, 3);
    expect(unityGammaToLinear(1)).toBe(1);
    expect(unityGammaToLinear(8.47)).toBeCloseTo(Math.pow(8.47, 2.2), 6);
    const srgb = color('_X', WHITE);
    const hdr = color('_Y', WHITE, false, 'linear');
    const st = vector('_Z_ST', [1, 1, 0, 0]);
    expect(hgrpColorParamValue(srgb, [1, 0.341, 0, 0.5]).map((v) => +v.toFixed(3))).toEqual([
      1, 0.095, 0, 0.5,
    ]);
    expect(hgrpColorParamValue(hdr, [2.24, 2.24, 2.24, 1])).toEqual([2.24, 2.24, 2.24, 1]);
    expect(hgrpColorParamValue(st, [6, 1, -0.23, 0])).toEqual([6, 1, -0.23, 0]);
    // every _ST / UV vector (speed, weights, rotation matrix) in the tables is linear; the
    // eye's three [HDR] colors are linear
    for (const struct of HGRP_PARAMS_STRUCTS) {
      for (const field of struct.fields) {
        for (const param of field.params) {
          if (param.kind !== 'color') continue;
          const isVector =
            /_ST$|UVSpeed|UVWeights|UVRotateMat|Vector|_VFXSpecialParam|^_Offset(Mask)?(Dir|Speed)$|^_(TilingOffset|DissolveDir|RefractDir|RBOffset|CanterOffset|EmissiveSpeed|CrackNoiseSpeed|DissolveCustomData|LightMapControls|OverrideLocalPos|BrightCenter|VFXParams1|SequenceFrameSize)$|Direction$/.test(
              param.key,
            );
          // Unity [HDR] (non-[Gamma]) colors are stored and uploaded linear: eye matcap/highlight/
          // scattering, character dissolve, LitEffect parallax/dissolve, VFXWater tint, FogSimple base
          const isHdr =
            ['_MatcapColor', '_EyeHighLightColor', '_EyeScatteringColor'].includes(param.key) ||
            (param.key === '_DissolveEmissiveColor' &&
              ['HGRPMaterialParams', 'HGRPVfxParams', 'HGRPLitEffectParams'].includes(
                struct.structName,
              )) ||
            (struct.structName === 'HGRPLitEffectParams' &&
              ['_ParallaxColor', '_ParallaxColorDark'].includes(param.key)) ||
            (struct.structName === 'HGRPVfxWaterParams' && param.key === '_TintColor') ||
            (struct.structName === 'HGRPFogSimpleParams' && param.key === '_BaseColor');
          expect(param.space, param.key).toBe(isVector || isHdr ? 'linear' : 'srgb');
        }
      }
    }
  });

  it('round-trips every direct param through its field offset', () => {
    const floats: Record<string, number> = {};
    const colors: Record<string, [number, number, number, number]> = {};
    let i = 1;
    for (const struct of HGRP_PARAMS_STRUCTS) {
      for (const field of struct.fields) {
        for (const param of field.params) {
          if (param.kind === 'float') {
            floats[param.key] = i++;
          } else {
            colors[param.key] = [i++, i++, i++, i++];
          }
        }
      }
    }
    for (const [variant, layout] of [
      ['CharacterNPR', HGRP_MATERIAL_PARAMS_LAYOUT],
      ['CharacterNPR_VFX', HGRP_VFX_PARAMS_LAYOUT],
      ['CharacterNPR_OverlayShadow', HGRP_OVERLAY_SHADOW_PARAMS_LAYOUT],
      ['VFXBaseV2', HGRP_VFXBASE_PARAMS_LAYOUT],
    ] as const) {
      const packed = packHGRPParams(layout, material(variant, { floats, colors }));
      for (const field of layout.fields) {
        if (field.pack) {
          continue;
        }
        const param = field.params[0];
        // a color param reaches the buffer decoded per its space, a vector as stored
        const expected =
          param.kind === 'float'
            ? [floats[param.key]]
            : Array.from(hgrpColorParamValue(param, colors[param.key]));
        const actual = Array.from(
          packed.subarray(field.offset / 4, field.offset / 4 + expected.length),
        );
        // float32 in the buffer vs float64 here: a decoded HDR value (pow 2.2 of a large
        // input) only agrees to ~7 significant digits, so the tolerance scales with the value
        for (let k = 0; k < expected.length; k++) {
          const tolerance = Math.max(1e-3, Math.abs(expected[k]) * 1e-6);
          expect(Math.abs(actual[k] - expected[k]), `${param.key}[${k}]`).toBeLessThanOrEqual(
            tolerance,
          );
        }
      }
    }
  });
});

describe('VFXBaseV2', () => {
  // VFXBaseV2's Properties defaults: what the effect samples for a slot the material leaves empty.
  // An empty _MainTex is white, so `_UseMainTexAsAlpha` then covers the whole quad; the
  // _SampleTexNUse enum (Disturb1, Disturb2, Weight, Mask, Blend, Dissolve) never routes a layer
  // into the main map.
  it('reads an empty slot as the shader Properties default', () => {
    const PROPERTIES_DEFAULT: Record<string, string> = {
      _MainTex: 'white',
      _SampleTex0: 'white',
      _SampleTex1: 'white',
      _SampleTex2: 'white',
      _SampleTex3: 'white',
      _SampleTex4: 'white',
      _SampleTex5: 'white',
      _OffsetTex: 'white',
      _OffsetMaskTex: 'white',
      _PositionTexture: 'white',
      _RotationTexture: 'white',
      _LookupTable: 'white',
    };
    expect([...HGRP_TEXTURE_SLOTS_BY_VARIANT.VFXBaseV2].sort()).toEqual(
      Object.keys(PROPERTIES_DEFAULT).sort(),
    );
    for (const slot of HGRP_TEXTURE_SLOTS_BY_VARIANT.VFXBaseV2) {
      expect(HGRP_TEXTURE_SLOTS[slot].unset ?? 'white', slot).toBe(PROPERTIES_DEFAULT[slot]);
    }
  });

  const field = (name: string) => {
    const found = HGRP_VFXBASE_PARAMS_LAYOUT.fields.find((f) => f.name === name);
    expect(found, name).toBeDefined();
    return found!.offset / 4;
  };
  const read = (packed: Float32Array, name: string, length: number) =>
    Array.from(packed.subarray(field(name), field(name) + length));
  const layers = (count: number, floats: Record<string, number> = {}) => {
    const enabled = (
      ['sampleTex0', 'sampleTex1', 'sampleTex2', 'sampleTex3', 'sampleTex4'] as const
    ).slice(0, count);
    return material('VFXBaseV2', { floats, permutation: { variant: 'VFXBaseV2', enabled } });
  };

  it('loads a preset as its own variant: layer keywords as subsystems, the render state from its floats', () => {
    const sheet = createHGRPMaterialFromPreset(
      'w',
      'M_fx_endminf_shuimo_33',
      preset(
        'HGRP/Effect/VFXBaseV2',
        {
          _UseSampleTex0: 1,
          _UseSampleTex1: 1,
          _UseSampleTex2: 1,
          _UseSoftBlend: 1,
          // the character effect's uniform name, a gate here, left off by the material
          _UseFresnel: 0,
          _SurfaceType: 1,
          _SrcBlend: 1,
          _DstBlend: 10,
          _CullMode: 0,
        },
        { _MainTex: 'm', _SampleTex0: 'n', _SampleTex1: 'w', _SampleTex2: 'k' },
      ),
      (file) => file,
    );
    expect(sheet.variant).toBe('VFXBaseV2');
    expect(sheet.customShaderId).toBe(
      'hgrp_vfxbase_shader+sampleTex0+sampleTex1+sampleTex2+softBlend',
    );
    expect(sheet.alphaMode).toBe('blend');
    expect(sheet.blendMode).toBe('premultiplied');
    expect(sheet.cullMode).toBe('none');

    const multiply = createHGRPMaterialFromPreset(
      'w',
      'darken',
      preset('HGRP/Effect/VFXBaseV2', {
        _SurfaceType: 1,
        _SrcBlend: 2,
        _DstBlend: 0,
        _CullMode: 2,
      }),
      (file) => file,
    );
    expect(multiply.blendMode).toBe('multiply');
    expect(multiply.cullMode).toBe('back');
    // _CullMode 1 culls the front faces, as the pass's Cull state does
    const shell = createHGRPMaterialFromPreset(
      'w',
      'shell',
      preset('HGRP/Effect/VFXBaseV2', {
        _SurfaceType: 1,
        _SrcBlend: 1,
        _DstBlend: 10,
        _CullMode: 1,
      }),
      (file) => file,
    );
    expect(shell.cullMode).toBe('front');
    // The character effect layer keeps its state in _CullMode too, not the character _Cull
    const arc = createHGRPMaterialFromPreset(
      'w',
      'arc',
      preset('HGRP/CharacterNPR_VFX', { _SurfaceType: 1, _CullMode: 0 }),
      (file) => file,
    );
    expect(arc.cullMode).toBe('none');
    // An empty layer samples the Properties white rather than dropping the keyword
    const bare = createHGRPMaterialFromPreset(
      'w',
      'bare',
      preset('HGRP/Effect/VFXBaseV2', { _UseSampleTex0: 1 }),
      (file) => file,
    );
    expect(bare.permutation.enabled).toEqual(['sampleTex0']);
  });

  it("packs each layer's roles as its layer count's variant declares them", () => {
    // Three layers: layer 0 takes roles 0, 2, 3; layer 1 roles 1..4; layer 2 roles 2..5
    const packed = packHGRPParams(
      HGRP_VFXBASE_PARAMS_LAYOUT,
      layers(3, {
        _SampleTex0UseWeight0: 1,
        _SampleTex0UseWeight4: 1,
        _SampleTex1UseWeight2: 1,
        _SampleTex1UseWeight5: 1,
        _SampleTex2UseWeight3: 1,
      }),
    );
    expect(read(packed, 'sample_tex0_roles', 4)).toEqual([1, 0, 0, 0]);
    expect(read(packed, 'sample_tex0_roles_blend', 2)).toEqual([0, 0]);
    expect(read(packed, 'sample_tex1_roles', 4)).toEqual([0, 0, 1, 0]);
    expect(read(packed, 'sample_tex1_roles_blend', 2)).toEqual([0, 0]);
    expect(read(packed, 'sample_tex2_roles', 4)).toEqual([0, 0, 0, 1]);
    expect(read(packed, 'sample_tex2_assign', 1)).toEqual([0]);
    expect(read(packed, 'sample_tex3_roles', 4)).toEqual([0, 0, 0, 0]);
    expect(read(packed, 'disturb_gates', 4)).toEqual([1, 0, 1, 0]);

    // Five layers: layer 0 is left the first disturb alone and stores it
    const five = packHGRPParams(HGRP_VFXBASE_PARAMS_LAYOUT, layers(5));
    expect(read(five, 'sample_tex0_roles', 4)).toEqual([1, 0, 0, 0]);
    expect(read(five, 'sample_tex0_assign', 1)).toEqual([1]);
    expect(read(five, 'sample_tex4_roles_blend', 2)).toEqual([0, 0]);
    expect(read(five, 'sample_tex4_assign', 1)).toEqual([0]);
  });

  it("tiles a layer by the roles it feeds and zeroes a disabled layer's gates", () => {
    const sheet = layers(2, { _SampleTex1UseWeight2: 1, _SampleTex0UseWeight0: 1 });
    sheet.colors = { _WeightTex_ST: [2, 3, 0.5, 0], _DisturbTex1_ST: [1.25, 0.5, 0, 0] };
    const packed = packHGRPParams(HGRP_VFXBASE_PARAMS_LAYOUT, sheet);
    expect(read(packed, 'sample_tex1_st', 4)).toEqual([2, 3, 0.5, 0]);
    expect(read(packed, 'sample_tex0_st', 4)).toEqual([1.25, 0.5, 0, 0]);
    const off = layers(0, { _SampleTex0UseWeight0: 1 });
    expect(read(packHGRPParams(HGRP_VFXBASE_PARAMS_LAYOUT, off), 'disturb_gates', 4)).toEqual([
      0, 0, 0, 0,
    ]);
  });
});

describe('VFXBaseV2 particle path', () => {
  const sheet = 'hgrp_vfxbase_shader+sampleTex0+softBlend';

  it('names the preset shaders a particle system can draw with', () => {
    expect(hgrpParticleVariantForShader('HGRP/Effect/VFXBaseV2')).toBe('VFXBaseV2');
    expect(hgrpParticleVariantForShader('HGRP/Effect/VFXRefract')).toBe('VFXRefract');
    expect(hgrpParticleVariantForShader('HGRP/Effect/VFXRadialBlur')).toBe('VFXRadialBlur');
    expect(hgrpParticleVariantForShader('HGRP/Effect/VFXDecal')).toBe('VFXDecal');
    expect(hgrpParticleVariantForShader('HGRP/Effect/VFXIce')).toBe('VFXIce');
    expect(hgrpParticleVariantForShader('HGRP/Effect/VFXWaterDitherAlpha')).toBe('VFXDitherAlpha');
    expect(hgrpParticleVariantForShader('HGRP/CharacterNPR')).toBe('CharacterNPR');
  });

  it('packs the TEXCOORD streams in list order across TEXCOORD boundaries', () => {
    expect(
      hgrpParticleTexcoordStreams(['position', 'normal', 'color', 'uv', 'custom1', 'custom2']),
    ).toEqual(['uv', 'custom1', 'custom2']);
    // Streams past the eight read components are never placed, whatever they are
    expect(hgrpParticleTexcoordStreams(['uv', 'uv2', 'custom1', 'size', 'tangent'])).toEqual([
      'uv',
      'uv2',
      'custom1',
    ]);
    // A custom data stream names its width: custom1X fills one component
    expect(hgrpParticleTexcoordStreams(['uv', 'uv2', 'center', 'custom1X', 'custom2'])).toEqual([
      'uv',
      'uv2',
      'center',
      'custom1X',
    ]);
    // Unity's Size stream is SizeXYZ, its three components
    expect(hgrpParticleTexcoordStreams(['uv', 'size', 'custom1'])).toEqual([
      'uv',
      'size',
      'custom1',
    ]);
    expect(() => hgrpParticleTexcoordStreams(['uv', 'rotation', 'custom1'])).toThrow(/rotation/);
    expect(() => hgrpParticleTexcoordStreams(['uv', 'vertexID'])).toThrow(/vertexID/);
  });

  it('reads a third TEXCOORD for the VFXDecal box: center, size xyz, custom1.xyz', () => {
    const streams = ['position', 'normal', 'color', 'tangent', 'center', 'size', 'custom1XYZ'];
    const id = hgrpParticleShaderId('hgrp_vfxdecal_shader', streams);
    expect(id).toBe('hgrp_vfxdecal_particle_shader@center-size-custom1XYZ');
    expect(hgrpParticleShaderForId(id)?.streams).toEqual(['center', 'size', 'custom1XYZ']);
    // The same streams on a two-TEXCOORD variant stop once the eight components are reached
    expect(hgrpParticleTexcoordStreams([...streams, 'uv'])).toEqual([
      'center',
      'size',
      'custom1XYZ',
    ]);
    expect(hgrpParticleTexcoordStreams([...streams, 'uv'], 3)).toEqual([
      'center',
      'size',
      'custom1XYZ',
      'uv',
    ]);
    const fragment = hgrpGeneratedFragment(
      hgrpParticleStreamsFragment(['center', 'size', 'custom1XYZ']),
      () => undefined,
    );
    expect(fragment).toContain(
      'out.texcoord0 = vec4<f32>(input.inst_position.x, input.inst_position.y, input.inst_position.z, input.inst_size.x);',
    );
    expect(fragment).toContain('out.texcoord2 = vec4<f32>(input.inst_custom1.z, 0.0, 0.0, 1.0);');
  });

  it('serializes the material permutation and the streams into one id and parses it back', () => {
    const id = hgrpParticleShaderId(sheet, ['position', 'color', 'uv', 'custom1']);
    expect(id).toBe('hgrp_vfxbase_particle_shader@uv-custom1+sampleTex0+softBlend');
    expect(hgrpParticleShaderForId(id)).toEqual({
      permutation: { variant: 'VFXBaseV2', enabled: ['sampleTex0', 'softBlend'] },
      streams: ['uv', 'custom1'],
    });
    expect(hgrpParticleShaderId('hgrp_vfxbase_shader', ['position', 'color'])).toBe(
      'hgrp_vfxbase_particle_shader@none',
    );
    expect(hgrpParticleShaderForId(sheet)).toBeUndefined();
    expect(hgrpParticleShaderId('hgrp_npr_shader+normal', ['uv'])).toBe(
      'hgrp_npr_particle_shader@uv+normal',
    );
    expect(() => hgrpParticleShaderId('hgrp_hair_shader+normal', ['uv'])).toThrow(/particle path/);
    expect(() =>
      hgrpParticleShaderForId('hgrp_vfxbase_particle_shader@uv-custom1-custom2-uv2'),
    ).toThrow(/canonical/);
    expect(() => hgrpParticleShaderForId('hgrp_vfxbase_particle_shader@uv+ramp')).toThrow(
      /does not apply/,
    );
  });

  it('builds TEXCOORD0/1 from the stream sources, widening missing components to (0, 0, 0, 1)', () => {
    const wgsl = hgrpGeneratedFragment(
      hgrpParticleStreamsFragment(['uv', 'custom1']),
      () => undefined,
    )!;
    expect(wgsl).toContain(
      'out.texcoord0 = vec4<f32>(particle.uv.x, particle.uv.y, input.inst_custom1.x, input.inst_custom1.y);',
    );
    expect(wgsl).toContain(
      'out.texcoord1 = vec4<f32>(input.inst_custom1.z, input.inst_custom1.w, 0.0, 1.0);',
    );
    const none = hgrpGeneratedFragment(hgrpParticleStreamsFragment([]), () => undefined)!;
    expect(none).toContain('out.texcoord0 = vec4<f32>(0.0, 0.0, 0.0, 1.0);');
  });
});

describe('VFXAdvance', () => {
  // VFXAdvance's Properties defaults: what the effect samples for a slot the material leaves empty
  it('reads an empty slot as the shader Properties default', () => {
    expect(
      Object.fromEntries(
        hgrpAllTextureBindings('VFXAdvance').map((b) => [b.slot, b.unset ?? 'white']),
      ),
    ).toEqual({ _MainTex: 'white', _BlendTex: 'black', _MaskTex: 'white', _DissolveTex: 'white' });
  });

  const field = (name: string) => {
    const found = HGRP_VFXADVANCE_PARAMS_LAYOUT.fields.find((f) => f.name === name);
    expect(found, name).toBeDefined();
    return found!.offset / 4;
  };

  it('loads the overlay presets as their keyword sets, premultiplied and culled by _CullMode', () => {
    const sets: [Record<string, number>, string][] = [
      [{}, 'hgrp_vfxadvance_shader'],
      [{ _UseBlend: 1, _UseCutOff: 1 }, 'hgrp_vfxadvance_shader+vfxAdvanceBlend+vfxAdvanceCutOff'],
      [{ _UseBlend: 1, _UseFresnel: 1 }, 'hgrp_vfxadvance_shader+fresnel+vfxAdvanceBlend'],
      [{ _UseMask: 1 }, 'hgrp_vfxadvance_shader+vfxAdvanceMask'],
      [
        { _UseCutOff: 1, _UseDissolve: 1, _UseScreenUV: 1 },
        'hgrp_vfxadvance_shader+screenUv+vfxAdvanceCutOff+vfxAdvanceDissolve',
      ],
    ];
    for (const [gates, id] of sets) {
      const sheet = createHGRPMaterialFromPreset(
        'fx',
        'sheet',
        preset(
          'HGRP/Effect/VFXAdvance',
          { ...gates, _SurfaceType: 1, _SrcBlend: 1, _DstBlend: 10, _CullMode: 2 },
          { _DissolveTex: 'noise' },
        ),
        (file) => file,
      );
      expect(sheet.variant).toBe('VFXAdvance');
      expect(sheet.customShaderId).toBe(id);
      expect(sheet.alphaMode).toBe('blend');
      expect(sheet.blendMode).toBe('premultiplied');
      expect(sheet.cullMode).toBe('back');
    }
  });

  it('switches a feature on by its keyword and packs its fields', () => {
    const base = createHGRPMaterialFromPreset(
      'fx',
      'sheet',
      preset('HGRP/Effect/VFXAdvance', { _SurfaceType: 1, _TintColorIntensity: 4 }),
      (file) => file,
    );
    const { material: overlay, unknown } = hgrpApplyMaterialOverride(
      base,
      {
        keywords: ['_USE_CUT_OFF'],
        floats: { _CutOffPosY: 1.5, _CutOffSpace: 1 },
        vectors: { _CutOffDirection: [0, 0, 1, 0] },
        textures: {},
      },
      'overlay',
      () => undefined,
    );
    expect(unknown).toEqual([]);
    expect(overlay.customShaderId).toBe('hgrp_vfxadvance_shader+vfxAdvanceCutOff');
    const packed = packHGRPParams(HGRP_VFXADVANCE_PARAMS_LAYOUT, overlay);
    expect(packed[field('cut_off_pos_y')]).toBe(1.5);
    expect(packed[field('cut_off_space')]).toBe(1);
    expect(packed[field('tint_intensity')]).toBe(4);
    expect(
      Array.from(packed.subarray(field('cut_off_direction'), field('cut_off_direction') + 4)),
    ).toEqual([0, 0, 1, 0]);
  });

  it('routes 3460..3640 and 3660..3740 renderQueues into afterDistortion and keeps distortion shaders in distortion', () => {
    expect(isAfterDistortionRenderQueue(3000)).toBe(false);
    expect(isAfterDistortionRenderQueue(3460)).toBe(true);
    expect(isAfterDistortionRenderQueue(3640)).toBe(true);
    expect(isAfterDistortionRenderQueue(3650)).toBe(false);
    expect(isAfterDistortionRenderQueue(3660)).toBe(true);
    expect(isAfterDistortionRenderQueue(3740)).toBe(true);

    const lateFx = createHGRPMaterialFromPreset(
      'fx',
      'late',
      { ...preset('HGRP/Effect/VFXBaseV2', { _SurfaceType: 1 }), renderQueue: 3500 },
      (file) => file,
    );
    expect(lateFx.renderQueue).toBe(3500);
    expect(hgrpRenderPhase(lateFx)).toBe('afterDistortion');

    const refractLate = createHGRPMaterialFromPreset(
      'fx',
      'refractLate',
      { ...preset('HGRP/Effect/VFXRefract', { _SurfaceType: 1 }), renderQueue: 3500 },
      (file) => file,
    );
    expect(hgrpRenderPhase(refractLate)).toBe('distortion');
  });

  it('loads HGRP/Effect/VFXTransparentDepthOnly as an active depth-only transparent material', () => {
    expect(hgrpUndrawnReason(HGRP_TRANSPARENT_DEPTH_ONLY_SHADER)).toBeUndefined();
    const depthOnly = createHGRPMaterialFromPreset(
      'fx',
      'depthOnly',
      { ...preset(HGRP_TRANSPARENT_DEPTH_ONLY_SHADER, { _ZWrite: 0, _ZTest: 4 }), renderQueue: 2995 },
      (file) => file,
    );
    expect(depthOnly.customShaderId).toBe(HGRP_TRANSPARENT_DEPTH_ONLY_SHADER_ID);
    expect(depthOnly.alphaMode).toBe('blend');
    expect(depthOnly.colorWrite).toBe(false);
    expect(depthOnly.renderQueue).toBe(2995);
    expect(depthOnly.variant).toBe('VFXFakeVolumeFog');
  });
});
