import type { HGRPShaderVariant } from './descriptor';

// A SUBSYSTEM is one feature of the HGRP shading model: a master switch, the texture slots it
// consumes, an optional WGSL hook and (through the field tables in params.ts, which tag every
// field with a subsystem id) its numeric parameters. Pure data; permutation.ts resolves a
// material's enabled set from it and wgsl.ts composes the shader from it. Design record:
// learnings shader-feature-gating.md.

export type HGRPSubsystemId =
  | 'surface'
  | 'base'
  | 'ramp'
  | 'shadow'
  | 'shadowLut'
  | 'normal'
  | 'sdf'
  | 'colorAdjustment'
  | 'spec'
  | 'metallicGloss'
  | 'clearCoat'
  | 'anisotropy'
  | 'stylizedFresnel'
  | 'hairStroke'
  | 'parallax'
  | 'matcapReflection'
  | 'uv2Color'
  | 'emission'
  | 'vfxSpecial'
  | 'fur'
  | 'furDye'
  | 'outline'
  | 'hairBand'
  | 'hairLines'
  | 'hairSplitNormal'
  | 'skinHighlight'
  | 'emotion'
  | 'eyeMatcap'
  | 'eyeHighlight'
  | 'eyeScatter'
  | 'eyeTint'
  | 'eyeParallax'
  | 'silkStockings'
  | 'browThrough'
  | 'vfx'
  | 'vfxNormalMap'
  | 'vfxEmission'
  | 'vfxVertexOffset'
  | 'vfxVertexOffsetMask'
  | 'vfxBase'
  | 'vfxBaseDisturb'
  | 'vfxBaseDissolve'
  | 'vfxBaseNearFade'
  | 'sampleTex0'
  | 'sampleTex1'
  | 'sampleTex2'
  | 'sampleTex3'
  | 'sampleTex4'
  | 'sampleTex5'
  | 'softBlend'
  | 'fresnel'
  | 'edgeColor'
  | 'polarUv'
  | 'screenUv'
  | 'vertexOffset'
  | 'houdiniVat'
  | 'houdiniVatRigid'
  | 'houdiniVatFluid'
  | 'houdiniVatParticle'
  | 'vertexOffsetMask'
  | 'vfxFog'
  | 'vfxLighting'
  | 'vfxBright'
  | 'vfxIce'
  | 'fogSimple'
  | 'fakeVolumeFog'
  | 'sixWay'
  | 'sixWayMask'
  | 'sixWayDissolve'
  | 'iceParallax'
  | 'iceFresnel'
  | 'iceDissolveTex'
  | 'vfxRefract'
  | 'refractMask'
  | 'refractBlend'
  | 'refractDissolve'
  | 'refractRbOffset'
  | 'refractRgbOffset'
  | 'refractSoftBlend'
  | 'refractSaturation'
  | 'refractPolarUv'
  | 'refractFresnelMask'
  | 'vfxRadialBlur'
  | 'radialBlurMask'
  | 'radialBlurPolarUv'
  | 'radialBlurSoftBlend'
  | 'vfxDitherAlpha'
  | 'ditherNormalMap'
  | 'ditherDisturb'
  | 'ditherMask'
  | 'ditherDissolve'
  | 'ditherMain2'
  | 'ditherVertexOffset'
  | 'ditherVertexOffsetMask'
  | 'ditherSubsurface'
  | 'ditherSequenceFrameNormal'
  | 'litEffect'
  | 'litEmissive'
  | 'litTwoBaseMap'
  | 'litEmissiveMask'
  | 'litDetail'
  | 'litParallax'
  | 'litDissolve'
  | 'characterDissolve'
  | 'vfxAdvance'
  | 'vfxAdvanceMask'
  | 'vfxAdvanceBlend'
  | 'vfxAdvanceCutOff'
  | 'vfxAdvanceDissolve'
  | 'vfxWater'
  | 'waterDisturb'
  | 'waterVertexOffset'
  | 'vfxWaterRefract'
  | 'waterRefractNormal'
  | 'waterRefractMask'
  | 'waterRefractDissolve'
  | 'waterRefractSoftBlend'
  | 'waterRefractSubsurface'
  | 'vfxCharacterOutline'
  | 'vfxCharacterGrowing'
  | 'vfxDecal'
  | 'decalPolarUv'
  | 'decalWeight'
  | 'decalDisturb'
  | 'decalMask'
  | 'decalParallax'
  | 'decalBlend'
  | 'decalDissolve'
  | 'decalNormalBlend'
  | 'decalFog'
  | 'leaf'
  | 'leafNormalMap';

// STATIC: the gate selects the shader permutation — the subsystem's textures are bound and its
// hook compiled in only when the gate is on, so the gate is not a uniform (a uniform copy of a
// compile-time decision is how the two drift apart). NUMERIC: the gate stays a uniform field
// (declared in params.ts) that the shader reads at run time; the subsystem's resources are
// always bound.
export type HGRPSubsystemTier = 'static' | 'numeric';

// The WGSL side of a static subsystem: the hook functions the shading stages call
// unconditionally, all defined by one include. The include defines them when the subsystem is
// on; when off, wgsl.ts generates a stub per hook with the same signature (copied from the
// include) returning `off`, so no branch and no texture declaration remain in the compiled
// shader. Most subsystems have one hook; the fur has one per stage (the vertex extrusion and the
// fragment coverage).
export interface HGRPHookFn {
  fn: string; // hook function name
  off: string; // return expression of the off-stub; may use the hook's parameter names
}

export interface HGRPSubsystemHook {
  include: string; // fragment path relative to shaders/
  hooks: readonly HGRPHookFn[];
}

// A variant on which the subsystem consumes other slots, through another hook include, than
// on the rest of the family. The hook keeps its name and signature, so one off-stub serves
// every variant; a slot may then have several consumers on that variant, and it is bound while
// any of them is on. `supersededBy`: on this variant another subsystem's keyword replaces this
// one's sampling — the hair shader's _SPECULAR_NORMALMAP reads both hair normals from
// _SplitNormalMap and never samples _NORMALMAP's _BumpMap — so the subsystem stays off (its
// off-stub stands in) while that one is enabled.
export interface HGRPSubsystemVariantOverride {
  textures?: readonly string[];
  include?: string;
  supersededBy?: HGRPSubsystemId;
}

export interface HGRPSubsystem {
  id: HGRPSubsystemId;
  // Master switch preset key; requires a tier.
  gate?: string;
  tier?: HGRPSubsystemTier;
  // The authored shader keyword of a static subsystem. A keyword some controller enables at run
  // time (VFX_CHARACTER_DISSOLVE) has no material property behind it, so a material's
  // `keywords` select the subsystem as its gate float would; a keyword-only subsystem has no
  // gate.
  keyword?: string;
  // Texture slots the subsystem consumes (the variant slot tables decide which variants bind
  // them; a static subsystem applies to a variant only when every slot is in its table).
  textures?: readonly string[];
  variants?: Partial<Record<HGRPShaderVariant, HGRPSubsystemVariantOverride>>;
  wgsl?: HGRPSubsystemHook;
  // The gate routes draw lists (DrawListBuilder / a pass stage reads it) rather than, or as
  // well as, selecting shader code, and only the listed variants' shaders carry the pass that
  // reads it: a material asset keeps the property whatever shader it is on (jsspsi's effect
  // materials carry _EnableOutline 1 though the effect shader has a single pass), so the gate
  // is read only where the pass exists (hgrpDrawListGateOn). A static gate gets a calibration
  // toggle only when something consumes it — a hook or the draw lists; a slot-only subsystem
  // awaiting its implementation (HGRP_UNIMPLEMENTED_SLOTS) shows no dead switch.
  drawList?: { variants: readonly HGRPShaderVariant[] };
  // The variants whose authored shader declares the gate. A subsystem with textures is placed by
  // the variant slot tables; a hook-only one names its variants here, or a stale toggle left on
  // another shader's material would switch it on. A slot name two shaders both bind (_MainTex
  // is the character effect's layer and the VFXBaseV2 main map) belongs on each variant to the
  // subsystem that names that variant here.
  shaders?: readonly HGRPShaderVariant[];
}

// Declaration order is the calibration GUI's widget order (params grouped by feature) and the
// canonical order of subsystem ids in a permutation shader id.
export const HGRP_SUBSYSTEMS: readonly HGRPSubsystem[] = [
  { id: 'surface' },
  { id: 'base', textures: ['_BaseMap'] },
  {
    id: 'ramp',
    gate: '_UseDiffRampMap',
    tier: 'static',
    textures: ['_DiffRampMap'],
    wgsl: {
      include: 'lighting/hgrp/ramp.wgsl',
      hooks: [{ fn: 'hgrp_ramp', off: 'vec4<f32>(smoothstep(0.25, 1.0, shade))' }],
    },
  },
  { id: 'shadow' },
  {
    id: 'shadowLut',
    gate: '_UseShadowLutTex',
    tier: 'static',
    textures: ['_ShadowLutTex'],
    wgsl: {
      include: 'lighting/hgrp/shadow_lut.wgsl',
      hooks: [
        {
          fn: 'hgrp_shadow_color',
          off:
            'hgrp_shadow_color_adjust(base, hgrp_material.shadow_color_brightness, ' +
            'hgrp_material.shadow_color_saturation)',
        },
      ],
    },
  },
  {
    id: 'normal',
    gate: '_UseBumpMap',
    tier: 'static',
    textures: ['_BumpMap'],
    variants: { CharacterNPR_Hair: { supersededBy: 'hairSplitNormal' } },
    wgsl: {
      include: 'lighting/hgrp/normal.wgsl',
      hooks: [
        { fn: 'hgrp_shading_normal', off: 'normalize(world_normal)' },
        { fn: 'hgrp_shading_normal_vertex', off: 'normalize(world_normal)' },
      ],
    },
  },
  {
    id: 'sdf',
    gate: '_UseSDFLightmap',
    tier: 'static',
    textures: ['_SDFLightmap', '_SDFMask'],
    wgsl: {
      include: 'lighting/hgrp/sdf.wgsl',
      // The face drips where the body beads (lighting/hgrp_weather.wgsl)
      hooks: [
        { fn: 'hgrp_shade_coord', off: 'vec4<f32>(shade_nl, 0.0, 1.0, 1.0)' },
        {
          fn: 'hgrp_skin_weather',
          off: 'hgrp_weather_skin(input, raw, n, view_dir, specular, roughness)',
        },
        { fn: 'hgrp_skin_snow_weight', off: '1.0' },
        { fn: 'hgrp_sdf_rim_info', off: 'hgrp_no_sdf_rim()' },
      ],
    },
  },
  // VFX color adjustment (_EnableVFXColorAdjustment, hgrp-shading-model §1.21): the standard
  // shader's last step before exposure — saturation, contrast, brightness, a blend toward a color,
  // and a view rim. A runtime switch in the authored material too, so a numeric gate.
  { id: 'colorAdjustment', gate: '_EnableVFXColorAdjustment', tier: 'numeric' },
  {
    id: 'spec',
    gate: '_UseSpecRampMap',
    tier: 'static',
    textures: ['_SpecRampMap'],
    wgsl: {
      include: 'lighting/hgrp/spec.wgsl',
      hooks: [{ fn: 'hgrp_spec_ramp_color', off: 'vec3<f32>(1.0)' }],
    },
  },
  {
    id: 'metallicGloss',
    gate: '_UseMetallicGlossMap',
    tier: 'static',
    textures: ['_MetallicGlossMap'],
    wgsl: {
      include: 'lighting/hgrp/metallic_gloss.wgsl',
      hooks: [
        {
          fn: 'hgrp_metallic_gloss',
          off:
            'vec4<f32>(hgrp_material.metallic, hgrp_material.specular, 1.0, ' +
            'hgrp_material.smoothness)',
        },
        {
          fn: 'hgrp_metallic_gloss_vertex',
          off:
            'vec4<f32>(hgrp_material.metallic, hgrp_material.specular, 1.0, ' +
            'hgrp_material.smoothness)',
        },
      ],
    },
  },
  // The clear coat (_CLEARCOAT, hgrp-shading-model §1.14): a second specular layer with its own
  // normal, F0 and roughness, masked by _ClearCoatMask.r. It takes its Fresnel from the key light's
  // diffuse and highlight, adds its own lobe there and under every rig light, and reflects the
  // environment a second time along its normal. Off-stub: a zero mask, the identity everywhere.
  {
    id: 'clearCoat',
    gate: '_ClearCoat',
    tier: 'static',
    textures: ['_ClearCoatMask'],
    wgsl: {
      include: 'lighting/hgrp/clear_coat.wgsl',
      hooks: [{ fn: 'hgrp_clear_coat', off: 'hgrp_no_clear_coat(n)' }],
    },
  },
  // Anisotropic specular (_ANISOTROPY_SPECULAR_ON, hgrp-shading-model §1.15): the key light's GGX
  // and the rig lights' D stretched along the tangent frame, a second stretched lobe, the
  // environment reflected off a bent normal; the surface map's G weights all of it. Standard shader
  // only.
  {
    id: 'anisotropy',
    gate: '_UseAnisotropy',
    tier: 'static',
    shaders: ['CharacterNPR'],
    wgsl: {
      include: 'lighting/hgrp/anisotropy.wgsl',
      hooks: [{ fn: 'hgrp_anisotropy', off: 'hgrp_no_anisotropy(n, g)' }],
    },
  },
  // Stylized fresnel (_STYLIZED_FRESNEL, hgrp-shading-model §1.16): a noise-broken view rim that
  // repaints the albedo and the shadow color's source toward _StylizedFresnelColor and emits it by
  // its alpha. The standard, skin and hair shaders all carry it (their slot tables bind the noise).
  {
    id: 'stylizedFresnel',
    gate: '_EnableStylizedFresnel',
    tier: 'static',
    textures: ['_StylizedFresnelNoiseMap'],
    wgsl: {
      include: 'lighting/hgrp/stylized_fresnel.wgsl',
      hooks: [{ fn: 'hgrp_stylized_fresnel', off: 'hgrp_no_stylized_fresnel()' }],
    },
  },
  // Hair stroke (_STROKE_ON, hgrp-shading-model §3.1): _StrokeMap.r shifts both Kajiya-Kay bands
  // per strand. Hair shader only (the slot is in the hair table alone).
  {
    id: 'hairStroke',
    gate: '_StrokeOn',
    tier: 'static',
    textures: ['_StrokeMap'],
    wgsl: {
      include: 'lighting/hgrp/hair_stroke.wgsl',
      hooks: [{ fn: 'hgrp_hair_stroke', off: '0.0' }],
    },
  },
  // Parallax glow (_PARALLAX_MAP, hgrp-shading-model §1.17): an emissive pattern marched through
  // _ParallaxTex along the tangent-space view ray, lit in _ParallaxColor. The standard shader's;
  // the eye's own parallax is the iris depth shift (eyeParallax).
  {
    id: 'parallax',
    gate: '_UseParallax',
    // VFXIce's _UseParallax is its own feature (iceParallax)
    shaders: ['CharacterNPR'],
    tier: 'static',
    textures: ['_ParallaxTex'],
    wgsl: {
      include: 'lighting/hgrp/parallax.wgsl',
      hooks: [{ fn: 'hgrp_parallax_glow', off: 'vec3<f32>(0.0)' }],
    },
  },
  // Matcap reflection (_MATCAP_ENV_REFLECTION_ON, hgrp-shading-model §1.19): the standard shader's
  // _UseMatcap replaces the cubemap the IBL reflects with the matcap read by the view-space
  // normal. Same gate key as the eye's matcap, a different feature: each names its shader.
  {
    id: 'matcapReflection',
    gate: '_UseMatcap',
    tier: 'static',
    shaders: ['CharacterNPR'],
    textures: ['_MatcapTex'],
    wgsl: {
      include: 'lighting/hgrp/matcap_reflection.wgsl',
      hooks: [{ fn: 'hgrp_env_radiance', off: 'env_cube(reflect(-view_dir, n), roughness)' }],
    },
  },
  // UV2 color (_UV2_COLOR, hgrp-shading-model §1.20): a second-UV mask tints the base at the roots
  // and in depth and replaces its alpha, faded edge-on — fur cards and tails.
  {
    id: 'uv2Color',
    gate: '_UseUV2Color',
    tier: 'static',
    textures: ['_ExtraAlphaMask'],
    wgsl: {
      include: 'lighting/hgrp/uv2_color.wgsl',
      hooks: [
        { fn: 'hgrp_uv2_color', off: 'base' },
        { fn: 'hgrp_uv2_surface_uv', off: 'uv0' },
      ],
    },
  },
  {
    id: 'emission',
    gate: '_UseEmission',
    tier: 'static',
    textures: ['_EmissionMap'],
    wgsl: {
      include: 'lighting/hgrp/emission.wgsl',
      hooks: [{ fn: 'hgrp_emission', off: 'vec3<f32>(0.0)' }],
    },
  },
  // The character VFX layer, the _CHARACTER_VFX_SPECIAL keyword of the standard, skin and hair
  // shaders alike (hgrp-shading-model §6.1): an HDR flow layer added to the shaded color — the
  // embers along Laevatian's cloth edges, the fissure glow through Ardelia's fur. Distinct from
  // `vfx` below, which is the stand-alone CharacterNPR_VFX effect material.
  {
    id: 'vfxSpecial',
    gate: '_EnableCharacterVFX',
    tier: 'static',
    textures: ['_VFXSpecialMainTex', '_VFXSpecialBlendTex'],
    wgsl: {
      include: 'lighting/hgrp/vfx_special.wgsl',
      hooks: [{ fn: 'hgrp_vfx_special', off: 'vec3<f32>(0.0)' }],
    },
  },
  // Fur (the standard shader's _CHARACTER_FUR keyword; hgrp-shading-model §6.2): the shells baked
  // into the mesh get pushed out per layer in the vertex stage and cut into strands, root-shaded
  // and lit toward the tips in the fragment stage. The noise map falls back to the Properties white
  // when a preset sets none (Ardelia's does), the direction map to the Properties bump.
  {
    id: 'fur',
    gate: '_UseCharacterFur',
    tier: 'static',
    textures: ['_FurDirMap', '_FurMap'],
    wgsl: {
      include: 'lighting/hgrp/fur.wgsl',
      hooks: [
        { fn: 'hgrp_fur_extrude', off: 'clip' },
        { fn: 'hgrp_fur_tint', off: 'base' },
        { fn: 'hgrp_fur_strands', off: 'vec3<f32>(1.0, 1.0, 0.0)' },
        { fn: 'hgrp_fur', off: 'HGRPFur(1.0, 0.0, 1.0, 0.0)' },
      ],
    },
  },
  // The fur's dye layer (_CHARACTER_FUR_DYE, its own keyword): a screen blend of
  // the dye map into the base color ahead of the shade blend.
  {
    id: 'furDye',
    gate: '_FurDyeEnable',
    tier: 'static',
    textures: ['_FurDyeMap'],
    wgsl: {
      include: 'lighting/hgrp/fur_dye.wgsl',
      hooks: [{ fn: 'hgrp_fur_dye', off: 'albedo' }],
    },
  },
  // Draw-list gate: the outline pass binds _OutlineMask in its own layout, so the subsystem
  // shapes no variant's shader and stays out of the permutation (permutation.ts). The pass is
  // the CharacterNPR family's second pass; the effect and shadow-shell shaders have none.
  {
    id: 'outline',
    gate: '_EnableOutline',
    tier: 'static',
    textures: ['_OutlineMask'],
    drawList: {
      variants: ['CharacterNPR', 'CharacterNPR_Skin', 'CharacterNPR_Hair', 'CharacterNPR_Eye'],
    },
  },
  { id: 'hairBand' },
  {
    id: 'hairLines',
    gate: '_UseLineMap',
    tier: 'static',
    textures: ['_LineMap'],
    wgsl: {
      include: 'lighting/hgrp/hair_lines.wgsl',
      hooks: [
        {
          fn: 'hgrp_hair_line_pattern',
          off: 'ceil(clamp(fract(uv0.x * hgrp_material.line_amount) - 0.5, 0.0, 1.0))',
        },
      ],
    },
  },
  {
    id: 'hairSplitNormal',
    gate: '_UseSpecBumpMap',
    tier: 'static',
    textures: ['_SplitNormalMap'],
    wgsl: {
      include: 'lighting/hgrp/hair_split_normal.wgsl',
      hooks: [
        { fn: 'hgrp_hair_diffuse_normal', off: 'mapped' },
        { fn: 'hgrp_hair_spec_normal', off: 'mapped' },
      ],
    },
  },
  {
    id: 'skinHighlight',
    gate: '_FaceHighlightMap',
    tier: 'static',
    textures: ['_HighlightMap'],
    wgsl: {
      include: 'lighting/hgrp/skin_highlight.wgsl',
      hooks: [{ fn: 'hgrp_face_highlight', off: 'vec3<f32>(0.0)' }],
    },
  },
  { id: 'emotion', gate: '_UseEmotionMap', tier: 'static', textures: ['_EmotionMap'] },
  {
    id: 'eyeMatcap',
    gate: '_UseMatcap',
    // The standard shader's _UseMatcap is the matcap reflection (matcapReflection)
    shaders: ['CharacterNPR_Eye'],
    tier: 'static',
    textures: ['_MatcapTex'],
    wgsl: {
      include: 'lighting/hgrp/eye_matcap.wgsl',
      hooks: [{ fn: 'hgrp_eye_matcap', off: 'HGRPEyeMatcap(vec2<f32>(0.0), vec3<f32>(0.0), n)' }],
    },
  },
  { id: 'eyeHighlight', gate: '_EyeHighLight', tier: 'numeric' },
  { id: 'eyeScatter' },
  { id: 'eyeTint' },
  { id: 'eyeParallax' },
  // Silk stockings (_SILK_STOCKINGS, hgrp-shading-model §1.12): a view-dependent coverage that
  // pulls the albedo and the shadow color toward _SilkStockingsColor, and an anisotropic GGX lobe
  // along the mesh tangent; _SilkStockingsMask drives the lobe in the advanced mode. Off-stub: the
  // inputs as sampled and no lobe.
  {
    id: 'silkStockings',
    gate: '_SilkStockings',
    tier: 'static',
    textures: ['_SilkStockingsMask'],
    wgsl: {
      include: 'lighting/hgrp/silk_stockings.wgsl',
      hooks: [
        { fn: 'hgrp_silk_coverage', off: 'HGRPSilkCoverage(albedo, shadow_color, 0.0)' },
        { fn: 'hgrp_silk_spec_term', off: '0.0' },
      ],
    },
  },
  // The hair's cut-out over the brow (hgrp-shading-model §5): where the mask is below
  // _HairBrowMaskThreshold the hair material's own draw discards; those strands are drawn again
  // by HGRPHairUnderBrowStage, yielding to the brow and iris. A hair without the mask yields
  // whole (textures.ts `unset`). Off-stub: an opaque mask.
  {
    id: 'browThrough',
    gate: '_DrawUnderBrow',
    tier: 'static',
    textures: ['_HairBrowMask'],
    wgsl: {
      include: 'lighting/hgrp/brow_cutout.wgsl',
      hooks: [{ fn: 'hgrp_brow_cutout', off: '1.0' }],
    },
  },
  {
    id: 'vfx',
    shaders: ['CharacterNPR_VFX'],
    textures: ['_MainTex', '_BlendTex', '_DisturbTex1', '_MaskTex'],
  },
  {
    id: 'vfxNormalMap',
    gate: '_EnableNormalMap',
    keyword: '_NORMAL_MAP',
    tier: 'static',
    shaders: ['CharacterNPR_VFX'],
    textures: ['_NormalMap'],
    wgsl: {
      include: 'lighting/hgrp/vfx_normal.wgsl',
      hooks: [{ fn: 'hgrp_vfx_normal', off: 'normal' }],
    },
  },
  {
    id: 'vfxEmission',
    gate: '_UseEmission',
    keyword: '_EMISSION',
    tier: 'static',
    shaders: ['CharacterNPR_VFX'],
    textures: ['_EmissionTex'],
    wgsl: {
      include: 'lighting/hgrp/vfx_emission.wgsl',
      hooks: [{ fn: 'hgrp_vfx_emission', off: 'vec3<f32>(0.0)' }],
    },
  },
  {
    id: 'vfxVertexOffset',
    gate: '_UseVertexOffset',
    keyword: '_USE_VERTOFFSET',
    tier: 'static',
    shaders: ['CharacterNPR_VFX'],
    textures: ['_OffsetTex'],
    wgsl: {
      include: 'lighting/hgrp/vfx_vertex_offset.wgsl',
      hooks: [{ fn: 'hgrp_vfx_vertex_offset', off: 'vec3<f32>(0.0)' }],
    },
  },
  {
    id: 'vfxVertexOffsetMask',
    gate: '_UseVertexOffsetMask',
    keyword: '_USE_VERTOFFSETMASK',
    tier: 'static',
    shaders: ['CharacterNPR_VFX'],
    textures: ['_OffsetMaskTex'],
    wgsl: {
      include: 'lighting/hgrp/vfx_vertex_offset_mask.wgsl',
      hooks: [{ fn: 'hgrp_vfx_vertex_offset_mask', off: '1.0' }],
    },
  },
  // HGRP/Effect/VFXBaseV2, the general effect shader (materials/HGRPVfxBase.wgsl): the main map
  // under a tint, and up to six sampled layers (_SAMPLE_TEX0.._5) each assigned to a role —
  // disturb, second disturb, weight, mask, blend, dissolve. The role switches (_UseDisturb,
  // _UseDissolve, _UseNearCameraFade) are runtime toggles in the authored material, so numeric.
  { id: 'vfxBase', shaders: ['VFXBaseV2'], textures: ['_MainTex'] },
  { id: 'vfxBaseDisturb', gate: '_UseDisturb', tier: 'numeric' },
  { id: 'vfxBaseDissolve', gate: '_UseDissolve', tier: 'numeric' },
  { id: 'vfxBaseNearFade', gate: '_UseNearCameraFade', tier: 'numeric' },
  vfxBaseSampleTex(0),
  vfxBaseSampleTex(1),
  vfxBaseSampleTex(2),
  vfxBaseSampleTex(3),
  vfxBaseSampleTex(4),
  vfxBaseSampleTex(5),
  // _USE_SOFTBLEND: the sheet fades out where it meets the opaque scene, over _SoftDistance of
  // view depth (the depth prepass). Off: opaque.
  {
    id: 'softBlend',
    gate: '_UseSoftBlend',
    tier: 'static',
    shaders: ['VFXBaseV2', 'FogSimple', 'VFXSmoke_SixWay'],
    variants: {
      FogSimple: { include: 'lighting/hgrp/fogsimple_soft_blend.wgsl' },
      VFXSmoke_SixWay: { include: 'lighting/hgrp/vfxsmokesixway_soft_blend.wgsl' },
    },
    wgsl: {
      include: 'lighting/hgrp/vfxbase_soft_blend.wgsl',
      hooks: [{ fn: 'hgrp_vfxbase_soft_blend', off: '1.0' }],
    },
  },
  // _USE_FRESNEL: a view rim that repaints toward _FresnelColor and, by _FresnelAffectOpacity,
  // carries the opacity. Off: the color and opacity as they are. VFXAdvance and VFXDitherAlpha run
  // the same rim on their own uniform blocks.
  {
    id: 'fresnel',
    gate: '_UseFresnel',
    keyword: '_USE_FRESNEL',
    tier: 'static',
    shaders: ['VFXBaseV2', 'VFXAdvance', 'VFXCaptureMesh', 'VFXDitherAlpha'],
    variants: {
      VFXAdvance: { textures: [], include: 'lighting/hgrp/vfxadvance_fresnel.wgsl' },
      VFXCaptureMesh: { textures: [], include: 'lighting/hgrp/vfxadvance_fresnel.wgsl' },
      VFXDitherAlpha: { textures: [], include: 'lighting/hgrp/vfxditheralpha_fresnel.wgsl' },
    },
    wgsl: {
      include: 'lighting/hgrp/vfxbase_fresnel.wgsl',
      hooks: [{ fn: 'hgrp_vfxbase_fresnel', off: 'color' }],
    },
  },
  // _USE_EDGECOLOR: a band where the sheet meets the opaque scene, by the view-depth gap to the
  // depth prepass — added (_EdgeColorMode 1) or, at mode 0, the colour tinted and the opacity
  // carried by the band alone. Off: the colour and opacity as they are.
  {
    id: 'edgeColor',
    gate: '_UseEdgeColor',
    keyword: '_USE_EDGECOLOR',
    tier: 'static',
    shaders: ['VFXBaseV2'],
    wgsl: {
      include: 'lighting/hgrp/vfxbase_edge_color.wgsl',
      hooks: [{ fn: 'hgrp_vfxbase_edge_color', off: 'color' }],
    },
  },
  // The polar and screen UV sets a layer's uv weights .z / .w mix in. The authored shader compiles
  // both under one keyword pair (_USE_POLARUV _USE_SCREENUV, on when either toggle is) and branches
  // on each toggle inside, so each is its own gate here. Off: the set reads zero. VFXDitherAlpha
  // builds no screen set: its layers weight it on a single exported material, and the set needs
  // the target size, which its opaque pass does not bind.
  {
    id: 'polarUv',
    gate: '_UsePolarUV',
    tier: 'static',
    shaders: ['VFXBaseV2', 'VFXAdvance', 'VFXDitherAlpha', 'VFXDitherAlphaNoLighting'],
    wgsl: {
      include: 'lighting/hgrp/vfxbase_polar_uv.wgsl',
      hooks: [{ fn: 'hgrp_vfxbase_polar_uv', off: 'vec2<f32>(0.0)' }],
    },
  },
  {
    id: 'screenUv',
    gate: '_UseScreenUV',
    tier: 'static',
    shaders: ['VFXBaseV2', 'VFXAdvance', 'VFXCaptureMesh'],
    variants: {
      VFXAdvance: { textures: [], include: 'lighting/hgrp/vfxadvance_screen_uv.wgsl' },
      VFXCaptureMesh: { textures: [], include: 'lighting/hgrp/vfxcapturemesh_screen_uv.wgsl' },
    },
    wgsl: {
      include: 'lighting/hgrp/vfxbase_screen_uv.wgsl',
      hooks: [{ fn: 'hgrp_vfxbase_screen_uv', off: 'vec2<f32>(0.0)' }],
    },
  },
  // _USE_VERTOFFSET: the vertex pushed along an axis or its normal by _OffsetTex.r, and
  // _USE_VERTOFFSETMASK, a second map that scales the push. Off: no push, an unmasked push.
  {
    id: 'vertexOffset',
    gate: '_UseVertexOffset',
    tier: 'static',
    shaders: ['VFXBaseV2'],
    textures: ['_OffsetTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxbase_vertex_offset.wgsl',
      hooks: [{ fn: 'hgrp_vfxbase_vertex_offset', off: 'vec3<f32>(0.0)' }],
    },
  },
  {
    id: 'vertexOffsetMask',
    gate: '_UseVertexOffsetMask',
    tier: 'static',
    shaders: ['VFXBaseV2'],
    textures: ['_OffsetMaskTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxbase_vertex_offset_mask.wgsl',
      hooks: [{ fn: 'hgrp_vfxbase_vertex_offset_mask', off: '1.0' }],
    },
  },
  // _VAT_SOFTBODY: a Houdini vertex animation texture (soft-body deformation) places every
  // vertex of a mesh renderer at the material's display frame. Off: the mesh as it is.
  {
    id: 'houdiniVat',
    keyword: '_VAT_SOFTBODY',
    tier: 'static',
    shaders: ['VFXBaseV2', 'VFXIce', 'LitEffect', 'VFXWaterRefract'],
    textures: ['_PositionTexture'],
    wgsl: {
      include: 'lighting/hgrp/houdini_vat.wgsl',
      hooks: [{ fn: 'hgrp_houdini_vat', off: 'vec3<f32>(0.0)' }],
    },
  },
  // _VAT_RIGIDBODY / _VAT_FLUIDBODY / _VAT_PARTICLE: rigid piece transforms, fluid lookup
  // remapping, and VAT particle point-clouds.
  {
    id: 'houdiniVatRigid',
    keyword: '_VAT_RIGIDBODY',
    tier: 'static',
    shaders: ['VFXBaseV2', 'VFXIce', 'LitEffect'],
    textures: ['_RotationTexture'],
    variants: {
      VFXBaseV2: { textures: ['_PositionTexture', '_RotationTexture'] },
      VFXIce: { textures: ['_PositionTexture', '_RotationTexture'] },
      LitEffect: { textures: ['_PositionTexture', '_RotationTexture'] },
    },
    wgsl: {
      include: 'lighting/hgrp/houdini_vat_rigid.wgsl',
      hooks: [{ fn: 'hgrp_houdini_vat_rigid', off: 'vec3<f32>(0.0)' }],
    },
  },
  {
    id: 'houdiniVatFluid',
    keyword: '_VAT_FLUIDBODY',
    tier: 'static',
    shaders: ['VFXBaseV2'],
    textures: ['_LookupTable'],
    variants: {
      VFXBaseV2: { textures: ['_PositionTexture', '_RotationTexture', '_LookupTable'] },
    },
    wgsl: {
      include: 'lighting/hgrp/houdini_vat_fluid.wgsl',
      hooks: [{ fn: 'hgrp_houdini_vat_fluid', off: 'vec3<f32>(0.0)' }],
    },
  },
  {
    id: 'houdiniVatParticle',
    keyword: '_VAT_PARTICLE',
    tier: 'static',
    shaders: ['VFXBaseV2'],
    textures: [],
    variants: {
      VFXBaseV2: { textures: ['_PositionTexture', '_RotationTexture'] },
    },
    wgsl: {
      include: 'lighting/hgrp/houdini_vat_particle.wgsl',
      hooks: [{ fn: 'hgrp_houdini_vat_particle', off: 'vec3<f32>(0.0)' }],
    },
  },
  // _USE_FOG: atmospheric fog distance weight on VFXBaseV2. Off: un-fogged output.
  {
    id: 'vfxFog',
    gate: '_UseFog',
    keyword: '_USE_FOG',
    tier: 'static',
    shaders: ['VFXBaseV2'],
    wgsl: {
      include: 'lighting/hgrp/vfxbase_fog.wgsl',
      hooks: [{ fn: 'hgrp_vfxbase_fog', off: 'out_rgb' }],
    },
  },
  // _USE_LIGHTING: directional key light + SH irradiance + punctual rig on VFXBaseV2. Off: unlit.
  {
    id: 'vfxLighting',
    gate: '_UseLighting',
    keyword: '_USE_LIGHTING',
    tier: 'static',
    shaders: ['VFXBaseV2'],
    wgsl: {
      include: 'lighting/hgrp/vfxbase_lighting.wgsl',
      hooks: [{ fn: 'hgrp_vfxbase_lighting', off: 'albedo' }],
    },
  },
  // _USE_BRIGHT / _USE_BRIGHT_SECTOR: procedural radial / scanline / sector reveal & noise distort.
  {
    id: 'vfxBright',
    gate: '_UseBright',
    keyword: '_USE_BRIGHT',
    tier: 'static',
    shaders: ['VFXBaseV2'],
    wgsl: {
      include: 'lighting/hgrp/vfxbase_bright.wgsl',
      hooks: [
        { fn: 'hgrp_vfxbase_bright_distort', off: 'vec2<f32>(0.0)' },
        { fn: 'hgrp_vfxbase_bright_color', off: 'color' },
      ],
    },
  },
  // HGRP/FogSimple (materials/HGRPFogSimple.wgsl): unlit fog, the shape mask thinned by the
  // noise. _USE_SOFTBLEND is softBlend; _USE_LIGHTING and _USE_FOG are not implemented.
  { id: 'fogSimple', shaders: ['FogSimple'], textures: ['_MainTex', '_NoiseTex'] },
  // HGRP/Effect/VFXFakeVolumeFog (materials/HGRPVfxFakeVolumeFog.wgsl): unlit box fog.
  // _USE_NOISE3D and _USE_FOG are not implemented.
  { id: 'fakeVolumeFog', shaders: ['VFXFakeVolumeFog'] },
  // HGRP/Effect/VFXSmoke_SixWay (materials/HGRPVfxSmokeSixWay.wgsl): the six-way lightmaps lit by
  // the key light and the environment. _USE_SIXWAY_LIGHTMAP is taken as on (every shipped
  // material sets it); fog, the punctual lights and the main / disturb / blend / weight /
  // emissive-ramp layers are not implemented.
  {
    id: 'sixWay',
    shaders: ['VFXSmoke_SixWay'],
    textures: ['_PositiveAxesLightmap', '_NegativeAxesLightmap'],
  },
  // _USE_MASK: the mask multiplies the tint. Off: white.
  {
    id: 'sixWayMask',
    gate: '_UseMask',
    tier: 'static',
    shaders: ['VFXSmoke_SixWay'],
    textures: ['_MaskTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxsmokesixway_mask.wgsl',
      hooks: [{ fn: 'hgrp_vfxsmokesixway_mask', off: 'vec4<f32>(1.0)' }],
    },
  },
  // _USE_DISSOLVE: x the coverage, y how far the edge color replaces the tint. Off: (1, 0).
  {
    id: 'sixWayDissolve',
    gate: '_UseDissolve',
    tier: 'static',
    shaders: ['VFXSmoke_SixWay'],
    textures: ['_DissolveTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxsmokesixway_dissolve.wgsl',
      hooks: [{ fn: 'hgrp_vfxsmokesixway_dissolve', off: 'vec2<f32>(1.0, 0.0)' }],
    },
  },
  // HGRP/Effect/VFXIce (materials/HGRPVfxIce.wgsl): unlit, the main map under a tint plus the
  // NRE map's normal (for the rim) and emissive mask. Its keywords are static subsystems.
  { id: 'vfxIce', shaders: ['VFXIce'], textures: ['_MainTex', '_NREMap'] },
  // _PARALLAX_MAP: a marched height mask that repaints toward _ParallaxColor. Off: no repaint.
  {
    id: 'iceParallax',
    gate: '_UseParallax',
    tier: 'static',
    shaders: ['VFXIce'],
    textures: ['_ParallaxTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxice_parallax.wgsl',
      hooks: [{ fn: 'hgrp_vfxice_parallax', off: 'color' }],
    },
  },
  // _USE_FRESNEL: the view rim (x) and the opacity it carries (y). Off: no rim, full opacity.
  {
    id: 'iceFresnel',
    gate: '_UseFresnel',
    tier: 'static',
    shaders: ['VFXIce'],
    wgsl: {
      include: 'lighting/hgrp/vfxice_fresnel.wgsl',
      hooks: [{ fn: 'hgrp_vfxice_fresnel', off: 'vec2<f32>(0.0, 1.0)' }],
    },
  },
  // _USE_DISSOLVE, which the authored shader compiles in when the dissolve reads _DissolveTex
  // (_DissolveTexChannel 1) rather than the main map's alpha. The keyword also requires the
  // _UseDissolve toggle, a uniform here: with it off the dissolve source is never read, so
  // gating on the channel alone draws the same picture. Off: the main map's alpha.
  {
    id: 'iceDissolveTex',
    gate: '_DissolveTexChannel',
    tier: 'static',
    shaders: ['VFXIce'],
    textures: ['_DissolveTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxice_dissolve_tex.wgsl',
      hooks: [{ fn: 'hgrp_vfxice_dissolve_source', off: 'main_alpha' }],
    },
  },
  // HGRP/Effect/VFXRefract (materials/HGRPVfxRefract.wgsl), a distortion shader: the scene color
  // copy read at an offset _RefractTex gives. Drawn in the distortion phase
  // (descriptor.ts hgrpRenderPhase).
  { id: 'vfxRefract', shaders: ['VFXRefract'], textures: ['_RefractTex'] },
  // _USE_MASK: the mask multiplies the color and the opacity. Off: white.
  {
    id: 'refractMask',
    gate: '_UseMask',
    tier: 'static',
    shaders: ['VFXRefract'],
    textures: ['_MaskTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxrefract_mask.wgsl',
      hooks: [{ fn: 'hgrp_vfxrefract_mask', off: 'vec4<f32>(1.0)' }],
    },
  },
  // _USE_BLEND: rgb = the color factor, a = the opacity factor. Off: neutral.
  {
    id: 'refractBlend',
    gate: '_UseBlend',
    tier: 'static',
    shaders: ['VFXRefract'],
    textures: ['_BlendTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxrefract_blend.wgsl',
      hooks: [{ fn: 'hgrp_vfxrefract_blend', off: 'vec4<f32>(1.0)' }],
    },
  },
  // _USE_SATURATION: the masked color desaturated toward its luma, then blended toward a
  // _ColorRamp strip read at that luma. Off: the color as it is.
  {
    id: 'refractSaturation',
    gate: '_UseSaturation',
    keyword: '_USE_SATURATION',
    tier: 'static',
    shaders: ['VFXRefract'],
    textures: ['_ColorRamp'],
    wgsl: {
      include: 'lighting/hgrp/vfxrefract_saturation.wgsl',
      hooks: [{ fn: 'hgrp_vfxrefract_saturation', off: 'rgb' }],
    },
  },
  // _USE_DISSOLVE: a coverage that scales the offset and, by _DissolveAffectBlend, the opacity.
  // Off: full coverage.
  {
    id: 'refractDissolve',
    gate: '_UseDissolve',
    tier: 'static',
    shaders: ['VFXRefract'],
    textures: ['_DissolveTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxrefract_dissolve.wgsl',
      hooks: [{ fn: 'hgrp_vfxrefract_dissolve', off: '1.0' }],
    },
  },
  // _USE_RBOFFSET: channels of a second, further-offset scene read pushed into the color (a
  // chromatic split). Off: the refracted color as read.
  {
    id: 'refractRbOffset',
    gate: '_UseRBOffset',
    tier: 'static',
    shaders: ['VFXRefract'],
    wgsl: {
      include: 'lighting/hgrp/vfxrefract_rb_offset.wgsl',
      hooks: [{ fn: 'hgrp_vfxrefract_rb_offset', off: 'base' }],
    },
  },
  // _USE_RGBOFFSET: the split reads two offsets (d and d·_GOffset) instead of one. It does
  // nothing without _USE_RBOFFSET (MASK+RGBOFFSET compiles to the same program as MASK alone). Off:
  // the single offset read.
  {
    id: 'refractRgbOffset',
    gate: '_UseRGBOffset',
    tier: 'static',
    shaders: ['VFXRefract'],
    wgsl: {
      include: 'lighting/hgrp/vfxrefract_rgb_offset.wgsl',
      hooks: [
        {
          fn: 'hgrp_vfxrefract_split',
          off:
            'max(base * hgrp_vfxrefract.rb_main_mask.rgb, ' +
            'hgrp_vfxrefract_scene(uv + offset) * hgrp_vfxrefract.rb_offset_mask.rgb)',
        },
      ],
    },
  },
  // _USE_SOFTBLEND: opacity over the view-depth gap to the opaque scene. Off: opaque.
  {
    id: 'refractSoftBlend',
    gate: '_UseSoftBlend',
    tier: 'static',
    shaders: ['VFXRefract'],
    wgsl: {
      include: 'lighting/hgrp/vfxrefract_soft_blend.wgsl',
      hooks: [{ fn: 'hgrp_vfxrefract_soft_blend', off: '1.0' }],
    },
  },
  // _UsePolarUV: a layer with _<Layer>SwitchUV 2 reads the polar set. Off: every layer reads uv0.
  {
    id: 'refractPolarUv',
    gate: '_UsePolarUV',
    keyword: '_USE_POLARUV',
    tier: 'static',
    shaders: ['VFXRefract'],
    wgsl: {
      include: 'lighting/hgrp/vfxrefract_polar_uv.wgsl',
      hooks: [{ fn: 'hgrp_vfxrefract_layer_base', off: 'uv0' }],
    },
  },
  // _USE_FRESNEL_MASK: view-angle fresnel attenuating the refraction offset. Off: unmasked.
  {
    id: 'refractFresnelMask',
    gate: '_UseFresnel',
    keyword: '_USE_FRESNEL_MASK',
    tier: 'static',
    shaders: ['VFXRefract'],
    wgsl: {
      include: 'lighting/hgrp/vfxrefract_fresnel_mask.wgsl',
      hooks: [{ fn: 'hgrp_vfxrefract_fresnel_mask', off: '1.0' }],
    },
  },
  // HGRP/Effect/VFXRadialBlur (materials/HGRPVfxRadialBlur.wgsl), a distortion shader: the
  // scene color copy smeared toward a projected centre.
  { id: 'vfxRadialBlur', shaders: ['VFXRadialBlur'] },
  {
    id: 'radialBlurMask',
    gate: '_UseMask',
    tier: 'static',
    shaders: ['VFXRadialBlur'],
    textures: ['_MaskTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxradialblur_mask.wgsl',
      hooks: [{ fn: 'hgrp_vfxradialblur_mask', off: 'vec4<f32>(1.0)' }],
    },
  },
  // _UsePolarUV: the mask reads the polar set when _MaskSwitchUV is 2. Off: uv0.
  {
    id: 'radialBlurPolarUv',
    gate: '_UsePolarUV',
    keyword: '_USE_POLARUV',
    tier: 'static',
    shaders: ['VFXRadialBlur'],
    wgsl: {
      include: 'lighting/hgrp/vfxradialblur_polar_uv.wgsl',
      hooks: [{ fn: 'hgrp_vfxradialblur_layer_base', off: 'uv0' }],
    },
  },
  // _USE_SOFTBLEND: opacity over the view-depth gap to the opaque scene. Off: opaque.
  {
    id: 'radialBlurSoftBlend',
    gate: '_UseSoftBlend',
    keyword: '_USE_SOFTBLEND',
    tier: 'static',
    shaders: ['VFXRadialBlur'],
    wgsl: {
      include: 'lighting/hgrp/vfxradialblur_soft_blend.wgsl',
      hooks: [{ fn: 'hgrp_vfxradialblur_soft_blend', off: '1.0' }],
    },
  },
  // HGRP/Effect/VFXDitherAlpha (materials/HGRPVfxDitherAlpha.wgsl): an opaque surface cut by a
  // screen-space dither of its alpha, emissive or lit (_UseLighting, a uniform).
  // VFXDitherAlphaNoLighting (materials/HGRPVfxDitherAlphaNoLighting.wgsl) is the same cut under
  // an unlit color pass.
  {
    id: 'vfxDitherAlpha',
    shaders: ['VFXDitherAlpha', 'VFXDitherAlphaNoLighting'],
    textures: ['_MainTex'],
  },
  // _NORMAL_MAP: the tangent normal map. Off: the vertex normal.
  {
    id: 'ditherNormalMap',
    gate: '_EnableNormalMap',
    tier: 'static',
    shaders: ['VFXDitherAlpha'],
    textures: ['_NormalMap'],
    wgsl: {
      include: 'lighting/hgrp/vfxditheralpha_normal.wgsl',
      hooks: [{ fn: 'hgrp_vfxditheralpha_normal', off: 'normal' }],
    },
  },
  // _USE_DISTURB: a scrolling offset map displacing the main map's UV. Off: no offset.
  {
    id: 'ditherDisturb',
    gate: '_UseDisturb',
    tier: 'static',
    shaders: ['VFXDitherAlpha', 'VFXDitherAlphaNoLighting'],
    textures: ['_DisturbTex1'],
    wgsl: {
      include: 'lighting/hgrp/vfxditheralpha_disturb.wgsl',
      hooks: [{ fn: 'hgrp_vfxditheralpha_disturb', off: 'vec2<f32>(0.0)' }],
    },
  },
  // _USE_MASK (the shader labels it alpha-only): a coverage factor from the mask's red or alpha.
  // Off: 1.
  {
    id: 'ditherMask',
    gate: '_UseMask',
    tier: 'static',
    shaders: ['VFXDitherAlpha', 'VFXDitherAlphaNoLighting'],
    textures: ['_MaskTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxditheralpha_mask.wgsl',
      hooks: [{ fn: 'hgrp_vfxditheralpha_mask', off: '1.0' }],
    },
  },
  // _USE_DISSOLVE: a noise threshold that eats the coverage and lights its edge. Off: nothing
  // eaten, no edge.
  {
    id: 'ditherDissolve',
    gate: '_UseDissolve',
    tier: 'static',
    shaders: ['VFXDitherAlpha', 'VFXDitherAlphaNoLighting'],
    textures: ['_DissolveTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxditheralpha_dissolve.wgsl',
      hooks: [{ fn: 'hgrp_vfxditheralpha_dissolve', off: 'vec2<f32>(1.0, 0.0)' }],
    },
  },
  // _USE_MAIN2 (the shader labels it color-only): a second map multiplied into or added to the
  // main color. Off: the main color.
  {
    id: 'ditherMain2',
    gate: '_UseMain2',
    tier: 'static',
    shaders: ['VFXDitherAlpha', 'VFXDitherAlphaNoLighting'],
    textures: ['_MainTex2'],
    wgsl: {
      include: 'lighting/hgrp/vfxditheralpha_main2.wgsl',
      hooks: [{ fn: 'hgrp_vfxditheralpha_main2', off: 'base' }],
    },
  },
  // _USE_VERTOFFSET: the vertex pushed along an axis or its normal by _OffsetTex.r (core/
  // hgrp_offset_lit_effect_mesh_vertex.wgsl). Off: no push.
  {
    id: 'ditherVertexOffset',
    gate: '_UseVertexOffset',
    tier: 'static',
    shaders: ['VFXDitherAlpha', 'VFXDitherAlphaNoLighting'],
    textures: ['_OffsetTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxditheralpha_vertex_offset.wgsl',
      hooks: [{ fn: 'hgrp_vfxditheralpha_vertex_offset', off: 'vec3<f32>(0.0)' }],
    },
  },
  // _USE_VERTOFFSETMASK: _OffsetMaskTex.r scales the push. Off: 1.
  {
    id: 'ditherVertexOffsetMask',
    gate: '_UseVertexOffsetMask',
    tier: 'static',
    shaders: ['VFXDitherAlpha', 'VFXDitherAlphaNoLighting'],
    textures: ['_OffsetMaskTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxditheralpha_vertex_offset_mask.wgsl',
      hooks: [{ fn: 'hgrp_vfxditheralpha_vertex_offset_mask', off: '1.0' }],
    },
  },
  // _SUBSURFACE: wrapped transmission & indirect subsurface scatter on VFXDitherAlpha. Off: 0.
  {
    id: 'ditherSubsurface',
    gate: '_UseSubsurface',
    keyword: '_SUBSURFACE',
    tier: 'static',
    shaders: ['VFXDitherAlpha'],
    wgsl: {
      include: 'lighting/hgrp/vfxditheralpha_subsurface.wgsl',
      hooks: [{ fn: 'hgrp_vfxditheralpha_subsurface', off: 'vec3<f32>(0.0)' }],
    },
  },
  // _USE_SEQUENCE_FRAME_NORMAL: flipbook tangent normal map. Off: base/normal map as-is.
  {
    id: 'ditherSequenceFrameNormal',
    gate: '_SequenceUseNormal',
    keyword: '_USE_SEQUENCE_FRAME_NORMAL',
    tier: 'static',
    shaders: ['VFXDitherAlpha'],
    textures: ['_SequenceNormalMap'],
    wgsl: {
      include: 'lighting/hgrp/vfxditheralpha_seq_normal.wgsl',
      hooks: [{ fn: 'hgrp_vfxditheralpha_seq_normal', off: 'normal' }],
    },
  },
  // HGRP/LitEffect (materials/HGRPLitEffect.wgsl): an opaque metallic-roughness surface lit by
  // the Default Lit model, plus emission.
  {
    id: 'litEffect',
    shaders: ['LitEffect'],
    textures: ['_BaseColorMap', '_NormalMap', '_MROMap'],
  },
  // _TWO_BASEMAP: a two-map material, no MRO map — the normal map carries the roughness in B and
  // the occlusion in A beside an RG normal, the base map's A the metallic. Off: the MRO map and
  // the AG-packed normal.
  {
    id: 'litTwoBaseMap',
    keyword: '_TWO_BASEMAP',
    tier: 'static',
    shaders: ['LitEffect'],
    wgsl: {
      include: 'lighting/hgrp/liteffect_two_base_map.wgsl',
      hooks: [
        { fn: 'hgrp_liteffect_maps', off: 'hgrp_liteffect_mro_maps(base, packed_normal, mro)' },
      ],
    },
  },
  // _EMISSIVE_MAP: emission from the map's four channels. Off: none. Selected by the keyword, not
  // _EnableEmissiveMap: the material editor sets one of _EMISSIVE_MAP / _EMISSIVE_MASK /
  // _EMISSIVE_NOMAP from _EmissiveMaskChannel, and _EnableEmissiveMap is 1 under each.
  {
    id: 'litEmissive',
    keyword: '_EMISSIVE_MAP',
    tier: 'static',
    shaders: ['LitEffect'],
    textures: ['_EmissiveMap'],
    wgsl: {
      include: 'lighting/hgrp/liteffect_emissive.wgsl',
      hooks: [{ fn: 'hgrp_liteffect_emissive', off: 'vec3<f32>(0.0)' }],
    },
  },
  // _EMISSIVE_MASK: _EmissiveColor masked by a channel of the surface maps (_EmissiveMaskChannel:
  // base A, normal B, normal A or MRO A). Off: none.
  {
    id: 'litEmissiveMask',
    keyword: '_EMISSIVE_MASK',
    tier: 'static',
    shaders: ['LitEffect'],
    wgsl: {
      include: 'lighting/hgrp/liteffect_emissive_mask.wgsl',
      hooks: [{ fn: 'hgrp_liteffect_emissive_mask', off: 'vec3<f32>(0.0)' }],
    },
  },
  // _DETAIL_MAP: a detail normal reoriented onto the base one, and the detail map's roughness and
  // albedo tint (or occlusion), by a mask and a view-depth falloff. Off: the base layer as is.
  {
    id: 'litDetail',
    gate: '_EnableDetailMap',
    keyword: '_DETAIL_MAP',
    tier: 'static',
    shaders: ['LitEffect'],
    textures: ['_DetailMap'],
    wgsl: {
      include: 'lighting/hgrp/liteffect_detail.wgsl',
      hooks: [{ fn: 'hgrp_liteffect_detail', off: 'layer' }],
    },
  },
  // _PARALLAX_MAP: a marched interior layer added to the emission. Off: none.
  {
    id: 'litParallax',
    gate: '_EnableParallaxMap',
    tier: 'static',
    shaders: ['LitEffect'],
    textures: ['_ParallaxMap', '_ParallaxNoiseMap'],
    wgsl: {
      include: 'lighting/hgrp/liteffect_parallax.wgsl',
      hooks: [{ fn: 'hgrp_liteffect_parallax', off: 'vec3<f32>(0.0)' }],
    },
  },
  // _USE_DISSOLVE: a noise-and-scan dissolve that discards and glows at its edge. Off: no cut,
  // no edge.
  {
    id: 'litDissolve',
    gate: '_UseDissolve',
    tier: 'static',
    shaders: ['LitEffect'],
    textures: ['_DissolveTex'],
    wgsl: {
      include: 'lighting/hgrp/liteffect_dissolve.wgsl',
      hooks: [{ fn: 'hgrp_liteffect_dissolve', off: 'vec2<f32>(0.0, 1.0)' }],
    },
  },
  // VFX_CHARACTER_DISSOLVE: the dissolve an entity
  // effect drives on the character's own materials — a clip along _CutOffDirection plus a
  // noise threshold, and an emissive band at the edge. Runtime-only: no material property
  // toggles the keyword, the effect's material override does. Every pass that draws the
  // material clips with it (outline, depth prepass, shadow caster). Off: nothing clipped, no
  // edge.
  {
    id: 'characterDissolve',
    keyword: 'VFX_CHARACTER_DISSOLVE',
    tier: 'static',
    shaders: [
      'CharacterNPR',
      'CharacterNPR_Skin',
      'CharacterNPR_Hair',
      'CharacterNPR_Eye',
      'CharacterNPR_VFX',
    ],
    textures: ['_DissolveTex'],
    // The effect layer runs the same cut on its own uniform block
    variants: {
      CharacterNPR_VFX: {
        textures: ['_DissolveTex'],
        include: 'lighting/hgrp/vfx_character_dissolve.wgsl',
      },
    },
    wgsl: {
      include: 'lighting/hgrp/character_dissolve.wgsl',
      hooks: [{ fn: 'hgrp_character_dissolve', off: 'vec3<f32>(0.0)' }],
    },
  },
  // HGRP/Effect/VFXAdvance (materials/HGRPVfxAdvance.wgsl): the main map under a tint, with the
  // features the entity effects' overlays use — each an authored shader keyword, switched by
  // its toggle. The polar / screen UV sets and the fresnel are VFXBaseV2's subsystems above.
  { id: 'vfxAdvance', shaders: ['VFXAdvance', 'VFXCaptureMesh'], textures: ['_MainTex'] },
  // _USE_MASK: the color and opacity multiplied by _MaskTex (read as (1, 1, 1, r) by default).
  // Off: unmasked.
  {
    id: 'vfxAdvanceMask',
    gate: '_UseMask',
    keyword: '_USE_MASK',
    tier: 'static',
    shaders: ['VFXAdvance', 'VFXCaptureMesh'],
    textures: ['_MaskTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxadvance_mask.wgsl',
      hooks: [{ fn: 'hgrp_vfxadvance_mask', off: 'vec4<f32>(1.0)' }],
    },
  },
  // _USE_BLEND: _BlendTex under _BlendTint added to the color where the coverage reaches.
  // Off: the color as it is.
  {
    id: 'vfxAdvanceBlend',
    gate: '_UseBlend',
    keyword: '_USE_BLEND',
    tier: 'static',
    shaders: ['VFXAdvance'],
    textures: ['_BlendTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxadvance_blend.wgsl',
      hooks: [{ fn: 'hgrp_vfxadvance_blend', off: 'color.rgb' }],
    },
  },
  // _USE_CUT_OFF: a clip along _CutOffDirection at _CutOffPosY, solid over _CutOffWidth and
  // fading out over _CutOffTransition, in world or object space. Off: full opacity, distance 0.
  {
    id: 'vfxAdvanceCutOff',
    gate: '_UseCutOff',
    keyword: '_USE_CUT_OFF',
    tier: 'static',
    shaders: ['VFXAdvance'],
    wgsl: {
      include: 'lighting/hgrp/vfxadvance_cut_off.wgsl',
      hooks: [{ fn: 'hgrp_vfxadvance_cut_off', off: 'vec2<f32>(1.0, 0.0)' }],
    },
  },
  // _USE_DISSOLVE: a noise threshold that eats the opacity and lights its edge. Off: nothing
  // eaten, no edge.
  {
    id: 'vfxAdvanceDissolve',
    gate: '_UseDissolve',
    keyword: '_USE_DISSOLVE',
    tier: 'static',
    shaders: ['VFXAdvance', 'VFXCaptureMesh'],
    textures: ['_DissolveTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxadvance_dissolve.wgsl',
      hooks: [{ fn: 'hgrp_vfxadvance_dissolve', off: 'vec2<f32>(1.0, 0.0)' }],
    },
  },
  // HGRP/Effect/VFXWater (materials/HGRPVfxWater.wgsl) & HGRP/Effect/VFXWaterRefract
  // (materials/HGRPVfxWaterRefract.wgsl): premultiplied transparent water surfaces sharing hgrp_vfxwater.
  { id: 'vfxWater', shaders: ['VFXWater'], textures: ['_MainTex'] },
  { id: 'vfxWaterRefract', shaders: ['VFXWaterRefract'], textures: ['_MainTex'] },
  // _USE_DISTURB: a scrolling offset map displacing the main map's UV. Off: no offset.
  {
    id: 'waterDisturb',
    gate: '_UseDisturb',
    tier: 'static',
    shaders: ['VFXWater', 'VFXWaterRefract'],
    textures: ['_DisturbTex1'],
    wgsl: {
      include: 'lighting/hgrp/vfxwater_disturb.wgsl',
      hooks: [{ fn: 'hgrp_vfxwater_disturb', off: 'vec2<f32>(0.0)' }],
    },
  },
  // _USE_VERTOFFSET: the vertex pushed along an axis or its normal by _OffsetTex.r. Off: no push.
  {
    id: 'waterVertexOffset',
    gate: '_UseVertexOffset',
    tier: 'static',
    shaders: ['VFXWater', 'VFXWaterRefract'],
    textures: ['_OffsetTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxwater_vertex_offset.wgsl',
      hooks: [{ fn: 'hgrp_vfxwater_vertex_offset', off: 'vec3<f32>(0.0)' }],
    },
  },
  {
    id: 'waterRefractNormal',
    gate: '_EnableNormalMap',
    keyword: '_NORMAL_MAP',
    tier: 'static',
    shaders: ['VFXWaterRefract'],
    textures: ['_NormalMap'],
    wgsl: {
      include: 'lighting/hgrp/vfxwaterrefract_normal.wgsl',
      hooks: [{ fn: 'hgrp_vfxwaterrefract_normal', off: 'normal' }],
    },
  },
  {
    id: 'waterRefractMask',
    gate: '_UseMask',
    keyword: '_USE_MASK',
    tier: 'static',
    shaders: ['VFXWaterRefract'],
    textures: ['_MaskTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxwaterrefract_mask.wgsl',
      hooks: [{ fn: 'hgrp_vfxwaterrefract_mask', off: '1.0' }],
    },
  },
  {
    id: 'waterRefractDissolve',
    gate: '_UseDissolve',
    keyword: '_USE_DISSOLVE',
    tier: 'static',
    shaders: ['VFXWaterRefract'],
    textures: ['_DissolveTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxwaterrefract_dissolve.wgsl',
      hooks: [{ fn: 'hgrp_vfxwaterrefract_dissolve', off: '1.0' }],
    },
  },
  {
    id: 'waterRefractSoftBlend',
    gate: '_UseSoftBlend',
    keyword: '_USE_SOFTBLEND',
    tier: 'static',
    shaders: ['VFXWaterRefract'],
    wgsl: {
      include: 'lighting/hgrp/vfxwaterrefract_soft_blend.wgsl',
      hooks: [{ fn: 'hgrp_vfxwaterrefract_soft_blend', off: '1.0' }],
    },
  },
  {
    id: 'waterRefractSubsurface',
    gate: '_UseSubsurface',
    keyword: '_SUBSURFACE',
    tier: 'static',
    shaders: ['VFXWaterRefract'],
    wgsl: {
      include: 'lighting/hgrp/vfxwaterrefract_subsurface.wgsl',
      hooks: [{ fn: 'hgrp_vfxwaterrefract_subsurface', off: 'vec3<f32>(0.0)' }],
    },
  },
  // HGRP/Effect/VFXCharacterOutline (materials/HGRPVfxCharacterOutline.wgsl): a tinted inverted
  // hull. Its _USE_FOCUS_SCREEN_CENTER keyword is a numeric gate here: no preset enables it,
  // and it only scales the alpha.
  { id: 'vfxCharacterOutline', shaders: ['VFXCharacterOutline'], textures: [] },
  // HGRP/Effect/VFXCharacterGrowing (materials/HGRPVfxCharacterGrowing.wgsl): the surface below
  // a cut-off plane, opaque only in a band at the plane.
  { id: 'vfxCharacterGrowing', shaders: ['VFXCharacterGrowing'], textures: [] },
  // HGRP/Effect/VFXDecal (materials/HGRPVfxDecal.wgsl): the box's back faces shade the opaque
  // scene inside it, read back from the scene depth; every layer samples the box-local xz.
  { id: 'vfxDecal', shaders: ['VFXDecal'], textures: ['_MainTex'] },
  // The polar set (_UsePolarUV, which compiles _USE_POLARUV and _USE_SCREENUV together): each
  // layer's _<Layer>SwitchUV 2 reads it. Off: every layer reads the box xz. No exported decal
  // selects the screen set (switch 1).
  {
    id: 'decalPolarUv',
    gate: '_UsePolarUV',
    tier: 'static',
    shaders: ['VFXDecal'],
    wgsl: {
      include: 'lighting/hgrp/vfxdecal_polar_uv.wgsl',
      hooks: [{ fn: 'hgrp_vfxdecal_uv', off: 'uv.mesh' }],
    },
  },
  // _USE_WEIGHT: a ramp scaling the disturb (_DisturbUseWeight) and the dissolve threshold
  // (_DissolveUseWeight). Off: 1.
  {
    id: 'decalWeight',
    gate: '_UseWeightTex',
    tier: 'static',
    shaders: ['VFXDecal'],
    textures: ['_WeightTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxdecal_weight.wgsl',
      hooks: [{ fn: 'hgrp_vfxdecal_weight', off: '1.0' }],
    },
  },
  // _USE_DISTURB: the UV offset the layers take × their _<Layer>TexUseDisturb. Off: none.
  {
    id: 'decalDisturb',
    gate: '_UseDisturb',
    tier: 'static',
    shaders: ['VFXDecal'],
    textures: ['_DisturbTex1'],
    wgsl: {
      include: 'lighting/hgrp/vfxdecal_disturb.wgsl',
      hooks: [{ fn: 'hgrp_vfxdecal_disturb', off: 'vec2<f32>(0.0)' }],
    },
  },
  // _USE_MASK: multiplied into the base color. Off: white.
  {
    id: 'decalMask',
    gate: '_UseMask',
    tier: 'static',
    shaders: ['VFXDecal'],
    textures: ['_MaskTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxdecal_mask.wgsl',
      hooks: [{ fn: 'hgrp_vfxdecal_mask', off: 'vec4<f32>(1.0)' }],
    },
  },
  // _USE_PARALLAX: a height-field march offsetting the main map, and the crack it lights. Off: no
  // offset, no crack.
  {
    id: 'decalParallax',
    gate: '_UseParallax',
    tier: 'static',
    shaders: ['VFXDecal'],
    textures: ['_DepthTex', '_CrackMask', '_CrackNoiseTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxdecal_parallax.wgsl',
      hooks: [
        { fn: 'hgrp_vfxdecal_parallax', off: 'vec2<f32>(0.0)' },
        { fn: 'hgrp_vfxdecal_crack', off: 'vec3<f32>(0.0)' },
      ],
    },
  },
  // _USE_BLEND: a color flow added over the base. Off: the base.
  {
    id: 'decalBlend',
    gate: '_UseBlend',
    tier: 'static',
    shaders: ['VFXDecal'],
    textures: ['_BlendTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxdecal_blend.wgsl',
      hooks: [{ fn: 'hgrp_vfxdecal_blend', off: 'color.rgb' }],
    },
  },
  // _USE_DISSOLVE: a noise threshold eating the coverage, its edge lit. Off: (coverage 1, edge 0).
  {
    id: 'decalDissolve',
    gate: '_UseDissolve',
    tier: 'static',
    shaders: ['VFXDecal'],
    textures: ['_DissolveTex'],
    wgsl: {
      include: 'lighting/hgrp/vfxdecal_dissolve.wgsl',
      hooks: [{ fn: 'hgrp_vfxdecal_dissolve', off: 'vec2<f32>(1.0, 0.0)' }],
    },
  },
  // _USE_NORMALBLEND: fades the decal where the scene surface turns away from the box's up axis.
  // Off: no fade.
  {
    id: 'decalNormalBlend',
    gate: '_UseNormalBlend',
    tier: 'static',
    shaders: ['VFXDecal'],
    wgsl: {
      include: 'lighting/hgrp/vfxdecal_normal_blend.wgsl',
      hooks: [{ fn: 'hgrp_vfxdecal_normal_blend', off: '1.0' }],
    },
  },
  {
    id: 'decalFog',
    gate: '_UseFog',
    keyword: '_USE_FOG',
    tier: 'static',
    shaders: ['VFXDecal'],
    wgsl: {
      include: 'lighting/hgrp/vfxdecal_fog.wgsl',
      hooks: [{ fn: 'hgrp_vfxdecal_fog', off: 'out_rgb' }],
    },
  },
  // HGRP/Foliage/Leaf (materials/HGRPLeaf.wgsl): the alpha-tested base map under the "Two
  // sided foliage" lighting.
  { id: 'leaf', shaders: ['Leaf'], textures: ['_BaseColorMap'] },
  // _NORMAL_MAP: the normal (rg), roughness (b) and transmission mask (1 - a) from _NormalMap.
  // Off: the texel (0.5, 0.5, 0.5, 0) — the vertex normal, mid roughness, full transmission.
  {
    id: 'leafNormalMap',
    gate: '_EnableNormalMap',
    keyword: '_NORMAL_MAP',
    tier: 'static',
    shaders: ['Leaf'],
    textures: ['_NormalMap'],
    wgsl: {
      include: 'lighting/hgrp/leaf_normal_map.wgsl',
      hooks: [{ fn: 'hgrp_leaf_normal_map', off: 'vec4<f32>(0.5, 0.5, 0.5, 0.0)' }],
    },
  },
];

// One of VFXBaseV2's sampled layers (_SAMPLE_TEXn; the authored keywords are cumulative, so a
// material enables a prefix of them). Off: a texel of zero, which the layer's role weights —
// packed zero for a disabled slot (params.ts) — never read anyway.
function vfxBaseSampleTex(slot: 0 | 1 | 2 | 3 | 4 | 5): HGRPSubsystem {
  return {
    id: `sampleTex${slot}`,
    gate: `_UseSampleTex${slot}`,
    tier: 'static',
    textures: [`_SampleTex${slot}`],
    wgsl: {
      include: `lighting/hgrp/vfxbase_sample_tex${slot}.wgsl`,
      hooks: [{ fn: `hgrp_vfxbase_sample_tex${slot}`, off: 'vec4<f32>(0.0)' }],
    },
  };
}

export function hgrpSubsystem(id: HGRPSubsystemId): HGRPSubsystem {
  const subsystem = HGRP_SUBSYSTEMS.find((candidate) => candidate.id === id);
  if (!subsystem) {
    throw new Error(`HGRP contract: unknown subsystem ${id}`);
  }
  return subsystem;
}

// The slots a subsystem consumes on a variant, and the hook include that samples them.
export function hgrpSubsystemTextures(
  subsystem: HGRPSubsystem,
  variant: HGRPShaderVariant,
): readonly string[] {
  return subsystem.variants?.[variant]?.textures ?? subsystem.textures ?? [];
}

export function hgrpSubsystemInclude(
  subsystem: HGRPSubsystem,
  variant: HGRPShaderVariant,
): string | undefined {
  return subsystem.variants?.[variant]?.include ?? subsystem.wgsl?.include;
}

// The subsystems that consume a texture slot on a variant (validate.ts guarantees every
// registered slot has a default owner; a variant override may add a second consumer).
export function hgrpSlotOwners(slot: string, variant: HGRPShaderVariant): HGRPSubsystem[] {
  return HGRP_SUBSYSTEMS.filter(
    (subsystem) =>
      (!subsystem.shaders || subsystem.shaders.includes(variant)) &&
      hgrpSubsystemTextures(subsystem, variant).includes(slot),
  );
}
