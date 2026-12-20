import type { ParamDefinition, ParamSchema } from '@renderer/params/schema';
import { type ParamLayout, paramLayout, paramStructWGSL } from '@renderer/params/layout';
import type { WuwaPresetMaterial } from '../../formats/preset';
import { WUWA_CALIBRATION, type WuwaCalibrationName } from '../calibration';

// The material uniform blocks of the family, declared once: each field names the WGSL member, the
// cooked value it comes from (a float, color or static switch of the slot's preset material, by
// its UE name) and its type and default. The WGSL struct, the packer and the values a cooked material yields
// all derive from these tables (paramLayout), so they cannot drift. The meaning of every field,
// read from the 3.6 shader dump, is the kb's design/wuwa-assets/material-contract.md.

type Source =
  | { scalar: string }
  | { vector: string }
  | { switch: string }
  // Up to four scalars packed into one vec4, in order (M_CharV2_Com's per-region tables)
  | { pack: readonly string[] }
  // Set by the family itself, not read from the cooked material
  | { derived: true };

export interface WuwaParam {
  source: Source;
  definition: ParamDefinition;
}

export const scalar = (name: string, value: number): WuwaParam => ({
  source: { scalar: name },
  definition: { type: 'f32', default: value },
});
export const vector = (name: string, value: readonly number[]): WuwaParam => ({
  source: { vector: name },
  definition: { type: 'vec4', default: value },
});
export const pack = (names: readonly string[], value: readonly number[]): WuwaParam => ({
  source: { pack: names },
  definition: { type: 'vec4', default: value },
});
// M_CharV2_Com's region table: one quantity of regions 0..3 (RegionIDTex's low or high nibble)
const regions = (quantity: string, value: number): WuwaParam =>
  pack(
    [0, 1, 2, 3].map((region) => `${region}_${quantity}`),
    [value, value, value, value],
  );
// M_CharV2_Com's hair: one quantity of its three highlight bands
const bands = (quantity: string, value: number): WuwaParam =>
  pack(
    [0, 1, 2].map((band) => `${band}_${quantity}`),
    [value, value, value, 0],
  );
// A static switch as a 0 / 1 float: the shader blends by it instead of branching
export const toggle = (name: string, value = false): WuwaParam => ({
  source: { switch: name },
  definition: { type: 'f32', default: value ? 1 : 0 },
});
// A value of the calibration block (render/calibration.ts), the same for every material
const calibrated = (name: WuwaCalibrationName): WuwaParam => ({
  source: { derived: true },
  definition: WUWA_CALIBRATION[name],
});

/** The main pass's block (`WuwaMaterialParams`, group 2 binding 0). */
export const WUWA_MATERIAL_PARAMS = {
  // Base color: MainTex x BaseColorTint, tinted toward SkinColor on skin
  base_color_tint: vector('BaseColorTint', [1, 1, 1, 1]),
  skin_color: vector('SkinColor', [1, 1, 1, 1]),
  // Shadow color: SubsurfaceColor (SkinSubsurfaceColor on skin), pulled toward the ramp by RampInt
  subsurface_color: vector('SubsurfaceColor', [0.5, 0.5, 0.5, 0]),
  skin_subsurface_color: vector('SkinSubsurfaceColor', [0.75, 0.66, 0.6, 1]),
  emission_color: vector('EmissionColor', [0, 0, 0, 0]),
  // Eye: the lights painted on the iris, placed in its uv. The glint (EM.x) at a centre (xy) and a
  // size (zw), faded toward the iris' rim over HeightLightScale, its strength the color's w
  eye_main_tint: vector('MainTexColorTint', [1, 1, 1, 1]),
  // The iris' own scale about its centre
  eye_size: vector('EyeSize', [1, 1, 1, 1]),
  eye_scale: scalar('EyeScale', 1),
  eye_glint: pack(
    ['HeightLight_PositionX', 'HeightLight_PositionY', 'HeightLight_WidthX', 'HeightLight_WidthY'],
    [0.5, 0.5, 1, 1],
  ),
  eye_glint_color: vector('HeightLight_Color', [0, 0, 0, 1]),
  eye_glint_scale: scalar('HeightLightScale', 0.45),
  // The disc: centre and inverse size, then its turn, its edge's width and whether it shows
  eye_disc: pack(
    ['ShapePosition01X', 'ShapePosition01Y', 'ShapeScaleX', 'ShapeScaleY'],
    [0.5, 0.5, 10, 10],
  ),
  eye_disc_shape: pack(['RotationAnlgle01', 'EdgeWidth', 'UseProLight'], [0, 0.6, 0, 0]),
  eye_edge_color: vector('EdgeColor', [0, 0, 0, 1]),
  // The HeightLightMap's shape: its centre (xy) and the other eye's move (zw); its size and turn
  eye_shape_place: pack(
    [
      'SecondLight_PositionX',
      'SecondLight_PositionY',
      'SecondLight_Position_02X',
      'SecondLight_Position_02Y',
    ],
    [0.25, 0.4, 0, 0],
  ),
  eye_shape: pack(['SecondLight_WidthX', 'SecondLight_WidthY', 'RotateAngle'], [1, 1, 0, 0]),
  height_light_color: vector('HeightLightColor', [0, 0, 0, 1]),
  eye_outline_color: vector('OutLineColor', [0, 0, 0, 1]),
  // Moves the disc and the shape together; LightDisable takes both back
  eye_light_placement: pack(
    ['LightPositionX', 'LightPositionY', 'LightDisable', 'LightDifferentScale'],
    [0, 0, 0, 1],
  ),
  // Eye: an iris per eye side by side in MainTex, placed by UV2 (UseDifferentColorEyes)
  eye_different_colors: toggle('UseDifferentColorEyes'),
  // The iris sunk behind the cornea (UseParallaxOcclusion, on unless a material turns it off): the
  // depth of EM.y's height field and an offset of the view, its x mirrored on the eye vertex
  // color G marks
  eye_parallax: toggle('UseParallaxOcclusion', true),
  eye_parallax_height: scalar('ParallaxHeight', 0.25),
  eye_parallax_offset: vector('ParallaxOffset', [0, 0, 0, 0]),

  normal_strength: scalar('NormalStrength', 1),
  // Skin: the vertex color band (UseSkinMask) or DefaultSkinFactor
  use_skin_mask: toggle('UseSkinMask'),
  default_skin_factor: scalar('DefaultSkinFactor', 0),
  spec_strength: scalar('SpecStrength', 0),
  shadow_color_dark: scalar('AniSwitch_ShadowColorDark', 1),
  shadow_color_bright: scalar('AniSwitch_ShadowColorBright', 1),
  desaturation: scalar('Desaturation', 0),
  // The emission mask MainTex.a x OpacityIntensity, decoded above DecodeSpecThreshold
  decode_spec_threshold: scalar('DecodeSpecThreshold', 0.9),
  // ... and below DecodeShadowThreshold the shadow mask (UseMainTexA, ToonCommon)
  decode_shadow_threshold: scalar('DecodeShadowThreshold', 0.5),
  // ToonCommon's view-dependent terminator (UseVDLShadowoffset)
  use_view_shadow_offset: toggle('UseVDLShadowoffset'),
  front_shadow_process_offset: scalar('FrontShadowProcessOffset', 0.4),
  back_shadow_process_offset: scalar('BackShadowProcessOffset', -0.1),
  opacity_intensity: scalar('OpacityIntensity', 1),

  // The lit term: n.l biased by the mask's shadow offset, then smoothstepped about ShadowProcess
  solid_shadow_process: scalar('SolidShadowProcess', 0.2),
  shadow_offset_adjust: scalar('ShadowOffsetAdjustFactor', 1),
  shadow_offset_power: scalar('ShadowOffsetPower', 1),
  mask_shadow_offset_strength: scalar('MaskShadowOffsetStrength', 0),
  shadow_process: scalar('ShadowProcess', 0.5),
  shadow_width: scalar('ShadowWidth', 0.03),
  solid_shadow_strength: scalar('SolidShadowStrength', 1),
  // The occlusion's top band that still takes the lit edge
  solid_shadow_width: scalar('SolidShadowWidth', 0.1),
  // The ramp: u the biased n.l (held under SolidShadow_RampPosition in occluded texels), v the row
  solid_shadow_ramp_position: scalar('SolidShadow_RampPosition', 0.2),
  ramp_position: scalar('RampPosition', 0.5),
  ramp_int: scalar('RampInt', 0),
  // The ramp's weight is TypeMask.y where UseRampMask is on, RampInt elsewhere (M_Char_Com)
  use_ramp_mask: toggle('UseRampMask'),
  // What of the lit albedo takes the ramp too: the whole surface (UseAllRampColor), else skin
  // (UseSkinAllRampColor; M_CharV2_Com's switch is UseOnlySkinRampColor), else nothing
  use_all_ramp_color: toggle('UseAllRampColor'),
  use_skin_all_ramp_color: toggle('UseSkinAllRampColor'),
  use_only_skin_ramp_color: toggle('UseOnlySkinRampColor'),
  // Degrees that lower the key light toward the horizon, 45 the whole way
  light_offset_pitch: scalar('LightOffset_Pitch', 0),
  light_emissive_int: scalar('LightEmissiveInt', 0),
  // The screen-space rim's width (GBuffer RT6.x, read by the deferred toon pass); 0 draws none
  toon_rim_width: scalar('ToonRimWidth', 0.03),

  use_normal_map: toggle('UseNormalMap'),
  use_toon_mask: toggle('UseToonMask'),
  // Skin is read from TypeMask.x instead of vertex color R
  use_type_mask: toggle('UseTypeMask'),
  use_ramp: toggle('UseRampColor'),
  use_sdf_shadow: toggle('UseSDFShadow'),
  use_toon_specular: toggle('UseToonSpecular'),
  use_main_tex_alpha_emission: toggle('UseMainTexA'),

  // The alpha test of fur cards (UseFurry, lighting/wuwa_fur.wgsl): Fur_Tex's strands on UV2
  // where the vertex alpha is at most 0.25 (UseVertexColor), faded toward the root by vertex R
  // (FurBlendUseVertexRFade), clipped where the card turns edge-on (UseTangentClip, MIN..MAX)
  // and by FurRangeStep; UseMainTexAlpha takes TypeMask.x x OpacityIntensity as the opacity
  use_furry: toggle('UseFurry'),
  // The fur cards are the regions [FurClusterMin, FurClusterMax] with FurMaskUseID (M_CharV2_Com),
  // less those the fur relief (FurParallaxMin..Max) and the skin take; by vertex alpha elsewhere
  fur_mask_use_id: toggle('FurMaskUseID'),
  fur_regions: pack(
    ['FurClusterMin', 'FurClusterMax', 'FurParallaxMin', 'FurParallaxMax'],
    [5, 5, 5, 5],
  ),
  // The fur relief (UseFurryParallax, lighting/wuwa_fur_relief.wgsl) on the regions
  // [FurParallaxMin, FurParallaxMax] of M_CharV2_Com, on vertex alpha 0.4..0.6 of M_Char_Com.
  // `use_fur_relief` is the switch, on where the base draws it (layers.ts)
  use_fur_relief: { source: { derived: true }, definition: { type: 'f32', default: 0 } },
  relief_vertex_mask: scalar('UseVertexAMask', 0),
  relief_shape: pack(['Height', 'HeightMapSize', 'FlowmapScale', 'Plane'], [0, 1, 1, 0]),
  relief_flow: pack(['FlowMapInt', 'FurRootInv', 'MinStep', 'MaxStep'], [0, 1, 8, 8]),
  relief_fade: pack(['ParallaxRimFadeMin', 'ParallaxRimFadeMax'], [0, 1, 0, 0]),
  // How far a card stands off the body along its normal, in centimetres (wuwa_extrude_fur)
  fur_length: scalar('Length', 0),
  fur_offset: scalar('FurOffset', 0),
  // Sheer cloth: the opacity from this floor up is the share of the surface that covers
  // (wuwa_sheer_coverage)
  translucent_dither: scalar('TranslucentDitherVaule', 0),
  // What shows through the part (WuwaThrough): 0 nothing, 1 sheer cloth, 2 a translucent material
  through: { source: { derived: true }, definition: { type: 'f32', default: 0 } },
  // A translucent M_Char_Com eases its opacity over Wet_OpacityPowerMin..Max (cloth_light_regions)
  use_translucent: toggle('UseTranslucent'),
  // Light through thin cloth (UseTranslucentCloth, wuwa_cloth_transmission): how thin the opacity
  // is and how far the light stands behind, each an offset and a width; the facing band, its floor
  // and the strength; the regions it applies to (M_Char_Com counts as region 5) and the range
  // M_CharV2_Com's opacity is eased over
  use_translucent_cloth: toggle('UseTranslucentCloth'),
  cloth_light_mask: pack(
    [
      'TranslucentMask_Offset',
      'TranslucentMask_Width',
      'ViewLightMask_Offset',
      'ViewLightMask_Width',
    ],
    [0, 0.5, 0, 0.5],
  ),
  cloth_light_facing: pack(
    ['TraClothFresnelMin', 'TraClothFresnelMax', 'TraClothFresnelInt', 'LightIntensity'],
    [0, 1, 0.5, 0],
  ),
  cloth_light_regions: pack(
    ['TransClothMin', 'TransClothMax', 'Wet_OpacityPowerMin', 'Wet_OpacityPowerMax'],
    [5, 5, 0, 1],
  ),
  use_tangent_clip: toggle('UseTangentClip'),
  use_main_tex_alpha: scalar('UseMainTexAlpha', 0),
  use_vertex_color: scalar('UseVertexColor', 0),
  fur_blend_use_vertex_r_fade: scalar('FurBlendUseVertexRFade', 0),
  fur_alpha_intensity: scalar('FurAlphaIntensity', 1),
  fur_tex_bias: scalar('FurTexBias', 0),
  fur_tex_u: scalar('FurTexU', 1),
  fur_uv_scale: scalar('FurUVScale', 1),
  fur_range_step: scalar('FurRangeStep', 0),
  fur_range_step_offset: scalar('FurRangeStepOffset', 0),
  tangent_clip_min: scalar('MIN', 0),
  tangent_clip_max: scalar('MAX', 1),

  // M_Char_Com's PBR block (UsePBR): Normal_Roughness_Metallic.z metal (a metal from 0.85),
  // .w roughness; a toon Blinn specular of SpecularPower (MetalSpecularPower on metal), the
  // EnvBRDF through the matcap (MatCapInt; MetalMatCapInt lit, MetalMatCapBack in the shade),
  // weighed by PBRRateIntensity; a metal's specular glows by MetalEmissionStrength
  use_pbr: toggle('UsePBR'),
  // The TypeMask band [0.5, 0.9] takes no PBR
  use_pbr_mask: toggle('使用PBRMask'),
  metallic_intensity: scalar('MetallicIntensity_Debug', 1),
  roughness_intensity: scalar('RoughnessIntensity_Debug', 1),
  specular_power: scalar('SpecularPower', 15),
  metal_specular_power: scalar('MetalSpecularPower', 20),
  pbr_rate: scalar('PBRRateIntensity', 1),
  matcap_int: scalar('MatCapInt', 1),
  metal_matcap_int: scalar('MetalMatCapInt', 5),
  metal_matcap_back: scalar('MetalMatCapBack', 4),
  metal_emission_strength: scalar('MetalEmissionStrength', 2),
  // The emission is EmissionColor alone, not over the albedo (UseAlphaBlendMode)
  emission_flat: toggle('UseAlphaBlendMode'),
  // The breathing of the emission above EmissionBreathThreshold (UseBreathLight)
  use_breath_light: toggle('UseBreathLight'),
  emission_strength: scalar('EmissionStrength', 1),
  emission_breath_threshold: scalar('EmissionBreathThreshold', 0.9),
  breathe_strength: scalar('BreatheStrength', 2),
  breathe_frequency: scalar('BreatheFrequency', 0),
  breathe_proportion: scalar('BreathePropotion', 0.5),

  // M_CharV2_Com (ToonCommon): every quantity by the texel's region (RegionIDTex), regions 0..3
  // one vec4 each, region 4 in the region4_* blocks; ranges of regions [min, max] pick the skin
  // and the regions that take the Fresnel overlay, the anisotropic lobe and the matcap's alpha
  use_region_id: toggle('UseRegionID'),
  region_metallic: regions('Metallic', 0),
  region_roughness: regions('Roughness', 0),
  region_shadow_width: regions('ShadowWidth', 0.01),
  region_spec_int: regions('Spec_Int', 1),
  region_spec_width: regions('Spec_Width', 0.5),
  region_spec_smooth: regions('Spec_Smooth', 1),
  // The ramp's row and weight are the region's with UseRampIDMask, RampIndex and RampInt elsewhere
  use_ramp_id_mask: toggle('UseRampIDMask'),
  region_ramp_id: regions('RampID', 0),
  region_ramp_int: regions('RampInt', 0.3),
  ramp_index: scalar('RampIndex', 0),
  region4_a: pack(['4_Metallic', '4_Roughness', '4_ShadowWidth', '4_Spec_Int'], [0, 0, 0.01, 1]),
  region4_b: pack(['4_Spec_Width', '4_Spec_Smooth', '4_RampID', '4_RampInt'], [0.5, 1, 0, 0.3]),
  region_skin_fresnel: pack(['SkinMin', 'SkinMax', 'FresnelMin', 'FresnelMax'], [5, 5, 5, 5]),
  region_aniso_matcap: pack(
    ['AnisotropyMin', 'AnisotropyMax', 'ExtraMatcapMin', 'ExtraMatcapMax'],
    [5, 5, 5, 5],
  ),
  // Metal and roughness from the table alone (1) or added to TypeMask.y / Normal_Roughness_Metallic.w
  // (0); ShadowWidth scaled by the region's; the matcap read with the mapped normal
  v2_flags: pack(
    ['UseIDMetallicParam', 'UseIDRoughnessParam', 'ShadowWidthUseID', 'UseTexNormal'],
    [0, 0, 0, 1],
  ),
  v2_aniso: pack(
    ['PBRAnisotropyU', 'PBRAnisotropyV', 'UsePixelTangent', 'EdgeEnvBRDFIntensity'],
    [0.2, 0.01, 1, 1],
  ),
  v2_matcap: pack(['NonMetallicMatCapInt', 'MatcapMaxMip'], [1, 5, 0, 0]),
  // Two Fresnel layers overlaid on the base color: each eases from its color at grazing views to
  // neutral 0.5 over [FresnelRangeMin, FresnelRangeMin x FresnelRangeMax]
  fresnel_color0: vector('0_FresnelColor', [0.5, 0.5, 0.5, 0]),
  fresnel_color1: vector('1_FresnelColor', [0.5, 0.5, 0.5, 0]),
  fresnel_range: pack(
    ['0_FresnelRangeMin', '0_FresnelRangeMax', '1_FresnelRangeMin', '1_FresnelRangeMax'],
    [0.3, 1, 0.1, 0.3],
  ),
  fresnel_shape: pack(
    ['0_FresnelRangePower', '1_FresnelRangePower', 'UseFresnel1', 'FresnelIntensity'],
    [1, 1, 0, 1],
  ),
  matcap_color: vector('MatcapColor', [1, 1, 1, 1]),
  pbr_specular_color: vector('PBRSpecularColor', [1, 1, 1, 1]),
  pbr_indirect_color: vector('PBRIndirectColor', [1, 1, 1, 1]),

  // M_CharV2_Com (ToonHair): three highlight bands across the strands, band i in component i.
  // Each is centred at Position along the strand, Width wide (narrowed by Scale as the strand
  // turns sideways, at least to ScaleArea) and moved by the camera's pitch (FlowMin) and at
  // grazing views (EdgeLift); two noises jitter its edges
  use_hair_highlight: toggle('UseHairHighlight'),
  hair_position: bands('Position', 0.5),
  hair_width: bands('Width', 0.1),
  hair_scale: bands('Scale', 0.3),
  hair_scale_area: bands('ScaleArea', 0),
  hair_flow_min: bands('FlowMin', 0),
  hair_edge_lift: bands('EdgeLift', 0),
  hair_middle_mute: bands('UseMiddleMute', 0),
  hair_use_noise: bands('UseNoise', 0),
  hair_use_noise_offset: bands('UseNoiseOffset', 0),
  hair_noise_up: bands('NoiseUpIntensity', 0),
  hair_noise_down: bands('NoiseDownIntensity', 0),
  hair_noise: pack(['1_TilingU', '1_OffsetU', '1_Intensity'], [1, 0, 1, 0]),
  hair_noise2: pack(['2_TilingU', '2_OffsetU', '2_Intensity'], [1, 0, 1, 0]),
  // Which of MaskTex.x / z and of the N.V row's r / g weighs a band; its strength lit and shaded
  hair_mask_channel: bands('HairMaskChannel', 0),
  hair_rim_hidden: bands('HairRimHiddenChannel', 0),
  hair_intensity: bands('HighlightColorIntensity', 1),
  hair_intensity_dark: bands('HighlightColorIntensity_Dark', 1),
  hair_highlight_use_add: scalar('UseAdd', 0),
  hair_highlight_use_emission: scalar('HighlightUseEmission', 0),
  // The hue shift of one layer (HueShiftChannel: 0 the base color, 1..3 a band)
  use_hue_shift: toggle('UseHueShift'),
  hue_shift_color: vector('HueShiftColor', [1, 1, 1, 0]),
  hue_shift: pack(['HueIntensity', 'HueTilling', 'HueOffset', 'HueShiftChannel'], [1, 1, 0, 0]),
  hue_shift_view: pack(
    ['NoV/NoHBlend', 'NoV/H Power', 'HueShiftFlip', '2D/3DSwitch'],
    [0, 1, 0, 1],
  ),
  // The regions of the body whose base color takes it
  hue_shift_regions: pack(['HueShiftMin', 'HueShiftMax'], [5, 5, 0, 0]),

  // Sparkle (UseSparkle, wuwa_sparkle): where the mask passes SparkleRange -+ SparkleSoft, on the
  // regions SparkleMin..Max of a body or face; `step` is the noise level a grain shows from.
  // LegacyMode is the older grain: SparkleColor without threshold or hue. `use_sparkle` is the
  // switch, on where the base draws it (layers.ts)
  use_sparkle: { source: { derived: true }, definition: { type: 'f32', default: 0 } },
  sparkle_legacy: toggle('LegacyMode'),
  sparkle_shape: pack(
    ['SparkleRange', 'SparkleSoft', 'SparkleBaseLuminance', 'SparkleTiling'],
    [0.5, 0.5, 0, 1],
  ),
  sparkle_light: pack(
    ['SparkleIntensity', 'SparkleIntensityMax', 'SparkleColorful', 'SparkleTimeSpeed'],
    [1, 1, 0, 0],
  ),
  sparkle_grain: pack(
    ['step', 'SparkleStrength(FOV)', 'UseSparkleFOVStrength', 'SparkleRangeMode'],
    [0, 1, 0, 0],
  ),
  // The regions, then the hair's mask: HairUVMap.a (0) or a highlight band (1..3)
  sparkle_regions: pack(['SparkleMin', 'SparkleMax', 'SparkleChannel'], [5, 5, 0, 0]),
  sparkle_uv: vector('Sparkle_UV_Switch', [1, 0, 0, 0]),
  // How far UV2.y stands in for the mask (SparkleMaskUseUV2, LegacyMode alone reads it)
  sparkle_mask_uv2: { source: { derived: true }, definition: { type: 'f32', default: 0 } },
  sparkle_tint: vector('HueShiftValue', [1, 1, 1, 1]),
  sparkle_color: vector('SparkleColor', [1, 1, 1, 1]),

  // The effect layers (UseEffectMaterial, wuwa_effect_layers), added to the emission: a second
  // pattern (or a flat color without UseSecond) and a Fresnel rim, under R_Noise_A_Mask's channel
  // the base material compiled in (layers.ts). The `derived` switches are on where the
  // variant has the slots for their textures
  use_effect_layers: { source: { derived: true }, definition: { type: 'f32', default: 0 } },
  use_second: { source: { derived: true }, definition: { type: 'f32', default: 0 } },
  // The flat color, shown where the material has no second pattern
  effect_mask_color: vector('EffectMaskColor', [0, 0, 0, 1]),
  use_second_noise: toggle('UseNoise'),
  use_second_bump: toggle('UseBumpOffset'),
  second_on_object: toggle('Second_UseObjectScreenUV'),
  second_uv_select: vector('SecondTex_UVSwitch', [1, 0, 0, 0]),
  // Tiling (xy), then drift a second (zw)
  second_uv: vector('Second_UV', [1, 1, 0, 0]),
  second_uv_offset: vector('Second_UV_Offset', [0, 0, 0, 0]),
  second_object_uv: vector('Second_ScreenObjectUV', [0, 0, 1, 1]),
  second_placing: pack(
    ['Second_Rotation', 'Second_UseScreenUV', 'Second_BumpHeightRadio', 'Second_BumpHeight'],
    [0, 0, 0, 0],
  ),
  // Power and gain of the refined texel, gain of the plain one, the blend from one to the other
  second_refine: vector('Second_Refine', [1, 1, 1, 0]),
  second_tint: vector('Second_ColorTint', [1, 1, 1, 1]),
  noise_uv_select: vector('Noise_UVSwitch', [1, 0, 0, 0]),
  noise_uv: vector('NoiseUV', [1, 1, 0, 0]),
  noise_shape: pack(
    ['NoiseStrength', 'Second_NoiseStrength', 'Noise_UseScreenUV'],
    [1, 0.15, 0, 0],
  ),
  use_effect_rim: toggle('UseRim'),
  effect_rim: pack(
    ['FresnelRim_RimRange', 'FresnelRim_Smooth', 'FresnelRim_Reverse', 'Effect_Progress'],
    [5, 0, 0, 0],
  ),
  effect_rim_color: vector('FresnelRim_RimColor', [0, 0, 0, 1]),
  use_effect_flow: toggle('UseFlowEffectEdge'),
  effect_flow_strength: scalar('FlowEffectEdge_Strength', 0.2),
  effect_mask_channel: {
    source: { derived: true },
    definition: { type: 'vec4', default: [1, 0, 0, 0] },
  },
  // The mask's UV, from UV0 (0) to UV2 (1)
  effect_mask_uv2: scalar('EffectMaskTexUV2Switch', 0),
  // 1 where the mask's r, g and b each weigh their own color channel
  effect_mask_split: { source: { derived: true }, definition: { type: 'f32', default: 0 } },

  // Stockings (UseStocking, wuwa_stocking.wgsl) on the TypeMask.x band [0.5, 0.9]: the color from
  // StockingEdgeColor at grazing views to StockingColor, a light facing the camera, an anisotropic
  // sheen along the vertex tangent
  use_stocking: toggle('UseStocking'),
  stocking_color: vector('StockingColor', [1, 1, 1, 1]),
  stocking_edge_color: vector('StockingEdgeColor', [1, 1, 1, 1]),
  stocking_range: pack(
    ['StockingRangeMin', 'StockingRangeMax', 'StockingIntensity', 'UseIDBMaskInStockingLight'],
    [0, 1, 0, 0],
  ),
  stocking_light_color: vector('StockingLightColor', [0, 0, 0, 0]),
  stocking_sheen: pack(
    ['StockingLightRangeMin', 'StockingLightRangeMax', 'AnistropyInt', 'AnistropyNormalInt'],
    [0, 1, 1, 0],
  ),
  stocking_sheen_color: vector('AnistropyColor', [0, 0, 0, 0]),

  // M_Char_Com_Special: its emission has no mask and its painted shade a fixed edge; some of its
  // compiled shaders take metal and roughness from two scalars (x on, y roughness, z metal)
  special: { source: { derived: true }, definition: { type: 'f32', default: 0 } },
  surface_scalars: {
    source: { derived: true },
    definition: { type: 'vec4', default: [0, 0, 0, 0] },
  },
  // Its starry sky (UseStarrySky, wuwa_starry_sky.wgsl): two layers of sparks, a wave of light and
  // Voronoi stars, where TypeMask.z shows it
  use_starry_sky: { source: { derived: true }, definition: { type: 'f32', default: 0 } },
  starry_uv: vector('StarrySky_UV_Switch', [1, 0, 0, 0]),
  starry_spark: pack(
    ['SparkTiling', 'SparkTimeSpeed', 'SparkIntensity', 'SparkIntensityMax'],
    [1, 0, 1, 1],
  ),
  starry_spark_light: pack(
    ['SparkPower', 'SparkStrength', 'Spark_BStrength', 'Spark_BStrengthWave'],
    [1, 1, 1, 1],
  ),
  starry_wave: pack(['WaveTiling', 'WaveSpeed', 'WaveNormalAmount', 'WaveAmount'], [1, 0, 0, 1]),
  starry_stars: pack(['StarIntensity', 'SeqSwitchFactor'], [1, 0, 0, 0]),
  starry_flow_low: vector('TintColorFlowNight02', [0, 0, 0, 0]),
  starry_flow_high: vector('TintColorFlowNight', [0, 0, 0, 0]),
  starry_flow_day: vector('TintColorFlowDay', [0, 0, 0, 0]),

  // Glass (M_Char_BlurTransLucentGlass): the opacity is MainTex.a x OpacityIntensity or, where
  // more, GlassOpacity plus a fifth of the edge, the fresnel term smoothstepped from
  // FresnelMaskOffset over FresnelMaskWidth (narrowed by Thickness x vertex alpha)
  glass_opacity: scalar('GlassOpacity', 0.1),
  fresnel_mask_offset: scalar('FresnelMaskOffset', 0.2),
  fresnel_mask_width: scalar('FresnelMaskWidth', 1),
  glass_thickness: scalar('Thickness', 0),
  // Glass on M_CharV2_Com (UseBlurTranslucentGlass): the regions that are glass, the width of the
  // facing band over which its tint eases from EdgeFresnelColor to none, and how much more opaque
  // it is where what lies behind is DepthMaskMin..Max x DepthMaskDistance centimetres off
  use_blur_glass: toggle('UseBlurTranslucentGlass'),
  opacity_add: scalar('OpacityAdd', 0),
  glass_regions: pack(
    ['BlurTranslucentMin', 'BlurTranslucentMax', 'EdgeFresnelWidth', 'DepMaskOpacity'],
    [5, 5, 1, 0],
  ),
  glass_depth: pack(['DepthMaskDistance', 'DepthMaskMin', 'DepthMaskMax'], [50, 0, 1, 0]),
  edge_fresnel_color: vector('EdgeFresnelColor', [1, 1, 1, 1]),
  thick_color: vector('ThickColor', [1, 1, 1, 1]),

  // The palette index of the head joint, whose posed frame the SDF face shadow reads the light
  // in; -1: the model's own frame (WuwaMaterialDescriptor.objectFrameJoint)
  object_frame_joint: { source: { derived: true }, definition: { type: 'f32', default: -1 } },
  alpha_cutoff: { source: { derived: true }, definition: { type: 'f32', default: 0 } },
  // 1 on an M_CharV2_Com face: its skin, ramp and shadow width go by region (RegionIDTex under
  // UseRegionID, fifths of TypeMask.w elsewhere), not by the TypeMask's band
  face_v2: { source: { derived: true }, definition: { type: 'f32', default: 0 } },

  // The deferred combine's lights (calibration block)
  character_light: calibrated('character_light'),
  character_rim: calibrated('character_rim'),
  rim_direction: calibrated('rim_direction'),
  character_ambient: calibrated('character_ambient'),
  ambient_intensity: calibrated('ambient_intensity'),
  shadow_light_share: calibrated('shadow_light_share'),
  cast_shadow_weight: calibrated('cast_shadow_weight'),
  time_of_day: calibrated('time_of_day'),
} as const satisfies Record<string, WuwaParam>;

/** The outline hull's block (`WuwaOutlineParams`), from the section's OL_* pass material. */
export const WUWA_OUTLINE_PARAMS = {
  outline_color: vector('OutlineColor', [0, 0, 0, 1]),
  // The stroke is MainTex x OutlineColorTint where UseMainTex is set, OutlineColor elsewhere
  outline_color_tint: vector('OutlineColorTint', [0.45, 0.45, 0.45, 0]),
  // The hull's world thickness: OutlineClipWidth (centimetres before the shader's 0.136414),
  // scaled by vertex color G from VertexGMinWidthFactor up (UseVertexGreen_OutlineWidth)
  outline_clip_width: scalar('OutlineClipWidth', 0.7),
  outline_vertex_g_min: scalar('VertexGMinWidthFactor', 0),
  // The pixel floor: a stroke under OutlineHoldDistance x 0.1 floor pixels keeps its own width,
  // a wider one is held at least a floor wide, and at most OutlineMax floors with UseOutlineMax
  outline_hold_distance: scalar('OutlineHoldDistance', 0.5),
  outline_max: scalar('OutlineMax', 1),
  outline_use_max: toggle('UseOutlineMax'),
  outline_use_main_tex: toggle('UseMainTex'),
  // Vertex color G scales the width
  outline_use_vertex_green: toggle('UseVertexGreen_OutlineWidth'),
  outline_pixel_scale: calibrated('outline_pixel_scale'),
  character_ambient: calibrated('character_ambient'),
  ambient_intensity: calibrated('ambient_intensity'),
  // Vertex color B pushes the hull back along the view ray by B x InnerOutlineMulti x
  // InnerOutlineOffset centimetres, sinking it behind the surface in front: the strokes inside
  // the silhouette (UseVertexColorB_InnerOutline)
  outline_use_inner: toggle('UseVertexColorB_InnerOutline'),
  inner_outline_multi: scalar('InnerOutlineMulti', 0),
  inner_outline_offset: scalar('InnerOutlineOffset', 0),
  // UseCurvature widens the stroke by CurvatureStrength over vertex color A, eased between
  // CurvatureMin and CurvatureMax
  outline_use_curvature: toggle('UseCurvature'),
  outline_curvature: pack(['CurvatureStrength', 'CurvatureMin', 'CurvatureMax'], [0, 0, 1, 0]),
  // A masked outline material draws no stroke where the vertex alpha is under its clip value
  outline_alpha_clip: { source: { derived: true }, definition: { type: 'f32', default: 0 } },
} as const satisfies Record<string, WuwaParam>;

export type WuwaMaterialParamName = keyof typeof WUWA_MATERIAL_PARAMS;
export type WuwaOutlineParamName = keyof typeof WUWA_OUTLINE_PARAMS;
export type WuwaParamValues = Record<string, number | readonly number[]>;

export function schemaOf(table: Readonly<Record<string, WuwaParam>>): ParamSchema {
  return Object.fromEntries(
    Object.entries(table).map(([name, { definition }]) => [name, definition]),
  );
}

export const WUWA_MATERIAL_LAYOUT: ParamLayout = paramLayout(schemaOf(WUWA_MATERIAL_PARAMS));
export const WUWA_OUTLINE_LAYOUT: ParamLayout = paramLayout(schemaOf(WUWA_OUTLINE_PARAMS));

/** The structs as WGSL, spliced in as the generated fragment generated/wuwa_params.wgsl. */
export function wuwaParamsWgsl(): string {
  return [
    '// Generated from render/material/params.ts: do not edit',
    paramStructWGSL('WuwaMaterialParams', WUWA_MATERIAL_LAYOUT),
    '',
    paramStructWGSL('WuwaOutlineParams', WUWA_OUTLINE_LAYOUT),
    '',
  ].join('\n');
}

/**
 * The values a preset material yields for a table. The cook resolves floats and colors over the
 * base material's defaults, so a value the material lacks is one its base does not have (an eye
 * material has no SkinColor) and keeps the table's default; so does a static switch the chain
 * leaves at its base's default, which the cook does not carry.
 */
export function wuwaParamValues(
  table: Readonly<Record<string, WuwaParam>>,
  material: WuwaPresetMaterial | undefined,
): WuwaParamValues {
  const values: WuwaParamValues = {};
  if (!material) return values;
  for (const [name, { source, definition }] of Object.entries(table)) {
    if ('scalar' in source) {
      const value = material.floats[source.scalar];
      if (value !== undefined) values[name] = value;
    } else if ('vector' in source) {
      const value = material.colors[source.vector];
      if (value !== undefined) values[name] = value;
    } else if ('pack' in source) {
      if (source.pack.some((ue) => material.floats[ue] !== undefined)) {
        const fallback = definition.default as readonly number[];
        values[name] = fallback.map((value, i) => material.floats[source.pack[i] ?? ''] ?? value);
      }
    } else if ('switch' in source) {
      if (material.keywords?.includes(source.switch)) values[name] = 1;
      else if (material.keywordsOff?.includes(source.switch)) values[name] = 0;
    }
  }
  return values;
}
