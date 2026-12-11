import { describe, expect, it } from 'vitest';
import type { RenderMaterialOverride } from '@renderer/frame/types';
import {
  createHGRPMaterialFromPreset,
  HGRP_FOGSIMPLE_PARAMS_LAYOUT,
  HGRP_LITEFFECT_PARAMS_LAYOUT,
  HGRP_MATERIAL_PARAMS_LAYOUT,
  HGRP_SHADER_ALIASES,
  HGRP_VFXADVANCE_PARAMS_LAYOUT,
  HGRP_VFXBASE_PARAMS_LAYOUT,
  HGRP_VFXDITHERALPHA_PARAMS_LAYOUT,
  HGRP_VFXWATER_PARAMS_LAYOUT,
  hgrpApplyMaterialOverride,
  hgrpColorParamValue,
  hgrpRenderPhase,
  packHGRPParams,
  unityGammaToLinear,
  unityLinearToGamma,
  color,
  WHITE,
} from '..';

function override(partial: Partial<RenderMaterialOverride>): RenderMaterialOverride {
  return { keywords: [], floats: {}, vectors: {}, textures: {}, ...partial };
}

const cloth = () =>
  createHGRPMaterialFromPreset(
    'c',
    'cloth',
    {
      shader: 'HGRP/CharacterNPR',
      textures: { _BaseMap: 'base.png' },
      floats: { _UseDiffRampMap: 1, _VFXColorAlpha: 1 },
      ints: {},
      colors: { _BaseColor: [1, 1, 1, 1] },
    },
    (file) => file,
  );

const field = (name: string) =>
  HGRP_MATERIAL_PARAMS_LAYOUT.fields.find((f) => f.name === name)!.offset / 4;

describe('entity VFX material override', () => {
  it('turns the dissolve keyword into the characterDissolve permutation on a new key', () => {
    const base = cloth();
    const { material, unknown, dropped } = hgrpApplyMaterialOverride(
      base,
      override({
        keywords: ['VFX_CHARACTER_DISSOLVE'],
        floats: {
          _UseDissolve: 1,
          _UseCutOff: 1,
          _CutOffPosY: 0.4,
          _DissolveScheduleOffset: 0.25,
          _DissolveEdgeSharp: 8,
          _VFXColorAlpha: 0.5,
          _NotAProperty: 3,
        },
        vectors: {
          _DissolveEmissiveColor: [766.99, 300, 10, 1],
          _CutOffDirection: [0, 1, 0, 0],
        },
        textures: { _DissolveTex: 'https://cdn/noise.png' },
      }),
      'hgrp_c_cloth#vfx:7',
      (url) => `asset:${url}`,
    );

    expect(material.materialKey).toBe('hgrp_c_cloth#vfx:7');
    expect(material.customShaderId).toBe('hgrp_npr_shader+ramp+characterDissolve');
    expect(material.textures).toEqual({
      _BaseMap: 'base.png',
      _DissolveTex: 'asset:https://cdn/noise.png',
    });
    expect(dropped).toEqual([]);
    // _VFXColorAlpha (the additive controller's fade) is a field; the made-up name is not
    expect(unknown).toEqual(['_NotAProperty']);

    // The base material and every other draw sharing it are untouched
    expect(base.customShaderId).toBe('hgrp_npr_shader+ramp');
    expect(base.floats._UseDissolve).toBeUndefined();
    expect(base.materialKey).toBe('hgrp_c_cloth');

    const packed = packHGRPParams(HGRP_MATERIAL_PARAMS_LAYOUT, material);
    expect(packed[field('use_dissolve')]).toBe(1);
    expect(packed[field('use_cut_off')]).toBe(1);
    expect(packed[field('cut_off_pos_y')]).toBeCloseTo(0.4);
    expect(packed[field('dissolve_schedule_offset')]).toBe(0.25);
    expect(packed[field('dissolve_edge_sharp')]).toBe(8);
    // [HDR] edge color: linear in, linear stored, linear packed
    expect(
      Array.from(
        packed.subarray(field('dissolve_emissive_color'), field('dissolve_emissive_color') + 4),
      ),
    ).toEqual([766.99, 300, 10, 1].map((v) => Math.fround(v)));
  });

  it('stores a linear override of an sRGB color so the shader reads it back unchanged', () => {
    for (const v of [0, 0.002, 0.2, 0.5, 1, 4.5]) {
      expect(unityGammaToLinear(unityLinearToGamma(v))).toBeCloseTo(v, 6);
    }
    const { material } = hgrpApplyMaterialOverride(
      cloth(),
      override({ vectors: { _BaseColor: [0.2, 0.5, 1, 0.7] } }),
      'k',
      () => undefined,
    );
    const shaderValue = hgrpColorParamValue(
      color('_BaseColor', WHITE, true),
      material.colors._BaseColor,
    );
    [0.2, 0.5, 1, 0.7].forEach((v, i) => expect(shaderValue[i]).toBeCloseTo(v, 6));
  });

  it('keeps the material texture when an override texture did not load', () => {
    const { material } = hgrpApplyMaterialOverride(
      cloth(),
      override({ textures: { _BaseMap: 'https://cdn/missing.png' } }),
      'k',
      () => undefined,
    );
    expect(material.textures._BaseMap).toBe('base.png');
  });

  it('applies semantic alphaScale and mainTexST across VFXBaseV2 and non-VFXBaseV2 variants', () => {
    const vfxBase = createHGRPMaterialFromPreset(
      'c',
      'vfx_base',
      {
        shader: 'HGRP/Effect/VFXBaseV2',
        textures: { _MainTex: 'base.png' },
        floats: { _TintColorAlpha: 0.8, _TintColorIntensity: 1 },
        ints: {},
        colors: { _TintColor: [1, 1, 1, 1] },
      },
      (file) => file,
    );
    const vfxAdv = createHGRPMaterialFromPreset(
      'c',
      'vfx_adv',
      {
        shader: 'HGRP/Effect/VFXAdvance',
        textures: { _MainTex: 'base.png' },
        floats: { _TintColorAlpha: 0.5 },
        ints: {},
        colors: { _TintColor: [1, 1, 1, 1] },
      },
      (file) => file,
    );

    const baseRes = hgrpApplyMaterialOverride(
      vfxBase,
      override({ alphaScale: 0.5, mainTexST: [0.5, 0.5, 0.25, 0] }),
      'k1',
      () => undefined,
    );
    expect(baseRes.unknown).toEqual([]);
    expect(baseRes.material.floats._TintColorAlpha).toBeCloseTo(0.4, 5);
    expect(baseRes.material.colors._MainTex_ST).toEqual([0.5, 0.5, 0.25, 0]);

    const advRes = hgrpApplyMaterialOverride(
      vfxAdv,
      override({ alphaScale: 0.5, mainTexST: [0.25, 0.25, 0.5, 0.5] }),
      'k2',
      () => undefined,
    );
    expect(advRes.unknown).toEqual([]);
    expect(advRes.material.floats._TintColorAlpha).toBeCloseTo(0.25, 5);
    expect(advRes.material.colors._MainTex_ST).toEqual([0.25, 0.25, 0.5, 0.5]);
  });

  it('preserves raw linear values for Unity [HDR] (non-Gamma) material params', () => {
    const lit = createHGRPMaterialFromPreset(
      'c',
      'lit',
      {
        shader: 'HGRP/LitEffect',
        textures: { _BaseColorMap: 'base.png' },
        floats: { _ParallaxStrength: 0.1, _DissolveEmissiveEdge: 1 },
        ints: {},
        colors: { _BaseColor: [1, 1, 1, 1] },
      },
      (file) => file,
    );
    const litRes = hgrpApplyMaterialOverride(
      lit,
      override({
        vectors: {
          _BaseColor: [0.25, 0.5, 0.75, 1],
          _ParallaxColor: [120, 45.5, 2.25, 1],
          _ParallaxColorDark: [3.5, 1.2, 0.4, 1],
          _DissolveEmissiveColor: [18, 6, 1.5, 1],
        },
      }),
      'lit#1',
      () => undefined,
    );
    // sRGB _BaseColor converts linear -> gamma in storage, then decodes back on pack
    expect(litRes.material.colors._BaseColor[0]).toBeCloseTo(unityLinearToGamma(0.25), 5);
    // [HDR] non-Gamma params stay raw linear in both storage and packed uniform buffer
    expect(litRes.material.colors._ParallaxColor).toEqual([120, 45.5, 2.25, 1]);
    expect(litRes.material.colors._ParallaxColorDark).toEqual([3.5, 1.2, 0.4, 1]);
    expect(litRes.material.colors._DissolveEmissiveColor).toEqual([18, 6, 1.5, 1]);

    const litPacked = packHGRPParams(HGRP_LITEFFECT_PARAMS_LAYOUT, litRes.material);
    const litOffset = (name: string) =>
      HGRP_LITEFFECT_PARAMS_LAYOUT.fields.find((f) => f.name === name)!.offset / 4;
    expect(
      Array.from(litPacked.subarray(litOffset('parallax_color'), litOffset('parallax_color') + 4)),
    ).toEqual([120, 45.5, 2.25, 1]);
    expect(
      Array.from(
        litPacked.subarray(litOffset('parallax_color_dark'), litOffset('parallax_color_dark') + 4),
      ),
    ).toEqual([3.5, 1.2, 0.4, 1].map((v) => Math.fround(v)));
    expect(
      Array.from(
        litPacked.subarray(
          litOffset('dissolve_emissive_color'),
          litOffset('dissolve_emissive_color') + 4,
        ),
      ),
    ).toEqual([18, 6, 1.5, 1]);

    const water = createHGRPMaterialFromPreset(
      'c',
      'water',
      {
        shader: 'HGRP/Effect/VFXWater',
        textures: { _MainTex: 'main.png' },
        floats: {},
        ints: {},
        colors: { _TintColor: [4.2, 2.1, 0.8, 0.9] },
      },
      (file) => file,
    );
    const waterPacked = packHGRPParams(HGRP_VFXWATER_PARAMS_LAYOUT, water);
    const waterTintOff =
      HGRP_VFXWATER_PARAMS_LAYOUT.fields.find((f) => f.name === 'tint_color')!.offset / 4;
    expect(Array.from(waterPacked.subarray(waterTintOff, waterTintOff + 4))).toEqual(
      [4.2, 2.1, 0.8, 0.9].map((v) => Math.fround(v)),
    );

    const fog = createHGRPMaterialFromPreset(
      'c',
      'fog',
      {
        shader: 'HGRP/FogSimple',
        textures: { _MainTex: 'main.png' },
        floats: {},
        ints: {},
        colors: { _BaseColor: [5.0, 2.5, 1.25, 0.6] },
      },
      (file) => file,
    );
    const fogPacked = packHGRPParams(HGRP_FOGSIMPLE_PARAMS_LAYOUT, fog);
    const fogColorOff =
      HGRP_FOGSIMPLE_PARAMS_LAYOUT.fields.find((f) => f.name === 'base_color')!.offset / 4;
    expect(Array.from(fogPacked.subarray(fogColorOff, fogColorOff + 4))).toEqual(
      [5.0, 2.5, 1.25, 0.6].map((v) => Math.fround(v)),
    );
  });

  it('maps SrcAlpha/One to additiveAlpha and recomputes dynamic pass-state overrides', () => {
    const base = createHGRPMaterialFromPreset(
      'c',
      'vfx_base',
      {
        shader: 'HGRP/Effect/VFXBaseV2',
        textures: { _MainTex: 'base.png' },
        floats: {
          _SurfaceType: 1,
          _BlendMode: 0,
          _SrcBlend: 5,
          _DstBlend: 1,
          _CullMode: 2,
          _ZWrite: 0,
          _ZTest: 4,
        },
        ints: {},
        colors: {},
      },
      (file) => file,
    );
    expect(base.blendMode).toBe('additiveAlpha');
    expect(base.alphaMode).toBe('blend');
    expect(base.cullMode).toBe('back');
    expect(base.depthWrite).toBe(false);
    expect(base.depthCompare).toBe('less-equal');

    // _BlendMode animated alone updates blendMode and _SrcBlend/_DstBlend without unknown keys
    const addRes = hgrpApplyMaterialOverride(
      base,
      override({
        floats: { _BlendMode: 1, _CullMode: 0, _ZWrite: 1, _ZTest: 8 },
      }),
      'vfx_base#add',
      () => undefined,
    );
    expect(addRes.unknown).toEqual([]);
    expect(addRes.material.blendMode).toBe('additive');
    expect(addRes.material.floats._SrcBlend).toBe(1);
    expect(addRes.material.floats._DstBlend).toBe(1);
    expect(addRes.material.cullMode).toBe('none');
    expect(addRes.material.depthWrite).toBe(true);
    expect(addRes.material.depthCompare).toBe('always');

    // Explicit _SrcBlend/_DstBlend override and opaque surface clip override
    const cutRes = hgrpApplyMaterialOverride(
      base,
      override({
        floats: {
          _SurfaceType: 0,
          _AlphaClip: 1,
          _AlphaClipThreshold: 0.35,
          _SrcBlend: 2,
          _DstBlend: 0,
        },
      }),
      'vfx_base#cut',
      () => undefined,
    );
    expect(cutRes.unknown).toEqual([]);
    expect(cutRes.material.alphaMode).toBe('mask');
    expect(cutRes.material.alphaCutoff).toBe(0.35);
    expect(cutRes.material.blendMode).toBe('multiply');
    expect(cutRes.material.depthWrite).toBe(true);
    expect(cutRes.material.depthCompare).toBe('less');
  });

  it('handles ditherAlpha on dither-capable variants and falls back gracefully elsewhere', () => {
    const ditherMat = createHGRPMaterialFromPreset(
      'c',
      'dither',
      {
        shader: 'HGRP/Effect/VFXDitherAlpha',
        textures: { _MainTex: 'base.png' },
        floats: { _TintColorAlpha: 0.8 },
        ints: {},
        colors: {},
      },
      (file) => file,
    );
    const ditherRes = hgrpApplyMaterialOverride(
      ditherMat,
      override({ ditherAlpha: 0.5 }),
      'dither#1',
      () => undefined,
    );
    expect(ditherRes.unknown).toEqual([]);
    expect(ditherRes.material.floats._TintColorAlpha).toBeCloseTo(0.4, 5);

    const packedDither = packHGRPParams(HGRP_VFXDITHERALPHA_PARAMS_LAYOUT, ditherRes.material);
    const alphaIdx =
      HGRP_VFXDITHERALPHA_PARAMS_LAYOUT.fields.find((f) => f.name === 'tint_alpha')!.offset / 4;
    expect(packedDither[alphaIdx]).toBeCloseTo(0.4, 5);

    // CharacterNPR lacks a dither threshold uniform: stays unchanged without false unknowns
    const charBase = cloth();
    const charRes = hgrpApplyMaterialOverride(
      charBase,
      override({ ditherAlpha: 0.25 }),
      'cloth#1',
      () => undefined,
    );
    expect(charRes.unknown).toEqual([]);
    expect(charRes.material.alphaMode).toBe(charBase.alphaMode);
  });

  it('supports E1 keywords, VAT modes, VFXCaptureMesh _OverrideLocalPos, and VFXWaterRefract', () => {
    const captureMat = createHGRPMaterialFromPreset(
      'c',
      'afterimage',
      {
        shader: 'HGRP/Effect/VFXCaptureMesh',
        textures: { _MainTex: 'main.png' },
        floats: { _UseScreenUV: 1, _UsePosYAsScreenV: 1 },
        ints: {},
        colors: {},
      },
      (file) => file,
    );
    const capRes = hgrpApplyMaterialOverride(
      captureMat,
      override({ vectors: { _OverrideLocalPos: [0, 1.25, 0, 0] } }),
      'afterimage#1',
      () => undefined,
    );
    expect(capRes.unknown).toEqual([]);
    expect(capRes.material.permutation.enabled).toContain('screenUv');
    const capPacked = packHGRPParams(HGRP_VFXADVANCE_PARAMS_LAYOUT, capRes.material);
    const offPos =
      HGRP_VFXADVANCE_PARAMS_LAYOUT.fields.find((f) => f.name === 'override_local_pos')!.offset / 4;
    expect(capPacked[offPos + 1]).toBeCloseTo(1.25, 5);

    const vfxBase = createHGRPMaterialFromPreset(
      'c',
      'smoke',
      {
        shader: 'HGRP/Effect/VFXBaseV2',
        textures: { _MainTex: 'main.png' },
        floats: {
          _UseFog: 1,
          _UseLighting: 1,
          _UseBright: 1,
          _IsSceneEffect: 1,
          _FogIntensity: 0.5,
          _RotateNormalToWorldUp: 0.25,
          _BrightType: 2,
        },
        ints: {},
        colors: {},
        keywords: ['_VAT_RIGIDBODY'],
      },
      (file) => file,
    );
    expect(vfxBase.permutation.enabled).toEqual(
      expect.arrayContaining(['houdiniVatRigid', 'vfxFog', 'vfxLighting', 'vfxBright']),
    );
    const basePacked = packHGRPParams(HGRP_VFXBASE_PARAMS_LAYOUT, vfxBase);
    const sceneIdx =
      HGRP_VFXBASE_PARAMS_LAYOUT.fields.find((f) => f.name === 'is_scene_effect')!.offset / 4;
    expect(basePacked[sceneIdx]).toBe(1);

    const waterRefract = createHGRPMaterialFromPreset(
      'c',
      'tangtang_ball',
      {
        shader: 'HGRP/Effect/VFXWaterRefract',
        textures: { _MainTex: 'main.png', _MaskTex: 'mask.png' },
        floats: { _UseMask: 1, _UseRefract: 1, _RefractThickness: 0.05 },
        ints: {},
        colors: {},
        keywords: ['_VAT_SOFTBODY', '_NORMAL_MAP'],
      },
      (file) => file,
    );
    expect(waterRefract.variant).toBe('VFXWaterRefract');
    expect(hgrpRenderPhase(waterRefract)).toBe('distortion');
    expect(waterRefract.permutation.enabled).toEqual(
      expect.arrayContaining(['houdiniVat', 'waterRefractNormal', 'waterRefractMask']),
    );
    const wrPacked = packHGRPParams(HGRP_VFXWATER_PARAMS_LAYOUT, waterRefract);
    const wrThickIdx =
      HGRP_VFXWATER_PARAMS_LAYOUT.fields.find((f) => f.name === 'refract_thickness')!.offset / 4;
    expect(wrPacked[wrThickIdx]).toBeCloseTo(0.05, 5);

    expect(HGRP_SHADER_ALIASES.VFXWaterDitherAlpha.unimplementedKeywords).toEqual([
      '_USE_SEQUENCE_FRAME_MV',
    ]);
    const waterDither = createHGRPMaterialFromPreset(
      'c',
      'water_dither',
      {
        shader: 'HGRP/Effect/VFXWaterDitherAlpha',
        textures: { _MainTex: 'main.png' },
        floats: { _UseSubsurface: 1, _SequenceUseNormal: 1 },
        ints: {},
        colors: {},
        keywords: ['_SUBSURFACE', '_USE_SEQUENCE_FRAME_NORMAL'],
      },
      (file) => file,
    );
    expect(waterDither.variant).toBe('VFXDitherAlpha');
    expect(waterDither.permutation.enabled).toEqual(
      expect.arrayContaining(['ditherSubsurface', 'ditherSequenceFrameNormal']),
    );
  });
});
