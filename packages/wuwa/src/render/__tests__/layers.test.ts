import { describe, expect, it } from 'vitest';
import type { WuwaPreset, WuwaPresetMaterial } from '../../formats/preset';
import { createWuwaMaterial, wuwaSampledTextures } from '../material/descriptor';

const TEXTURES = {
  MainTex: 'main.ktx2',
  MaskTex: 'mask.ktx2',
  Second_RGB: 'second.ktx2',
  R_Noise_A_Mask: 'noise.ktx2',
  CommonNoiseMap: 'sparkle.ktx2',
};

function material(over: Partial<WuwaPresetMaterial>): WuwaPresetMaterial {
  return {
    shader: 'M_Char_Com',
    kind: 'main',
    state: {
      shadingModel: 'MSM_ToonCommon',
      blendMode: 'BLEND_Opaque',
      twoSided: false,
      alphaCutoff: 0.3333,
    },
    textures: TEXTURES,
    floats: {},
    colors: {},
    ...over,
  };
}

function build(over: Partial<WuwaPresetMaterial>) {
  const preset = {
    character: 'test',
    materials: { MI_A: material(over) },
    sections: [{ index: 0, node: '0_MI_A', passes: ['MI_A'], castShadow: true }],
  } as unknown as WuwaPreset;
  return {
    ...createWuwaMaterial(preset, 'MI_A', (file) => file),
    sampled: wuwaSampledTextures(preset),
  };
}

const EFFECT = ['UseEffectMaterial', 'UseSecond'];
const HAIR_V2 = {
  shader: 'M_CharV2_Com',
  state: {
    shadingModel: 'MSM_ToonHair',
    blendMode: 'BLEND_Opaque',
    twoSided: false,
    alphaCutoff: 0.3333,
  },
};

describe('wuwa layers', () => {
  it('binds and loads the layer textures only where a layer is drawn', () => {
    const plain = build({});
    expect(plain.params.use_effect_layers).toBe(0);
    expect(plain.sampled).toEqual(['main.ktx2', 'mask.ktx2']);

    const layered = build({ keywords: EFFECT });
    expect(layered.params).toMatchObject({ use_effect_layers: 1, use_second: 1 });
    expect(layered.textures).toMatchObject({
      height_light_tex: 'second.ktx2',
      region_tex: 'noise.ktx2',
    });
    expect(layered.sampled).not.toContain('sparkle.ktx2');
  });

  it('keeps the second pattern off a hair whose normal map fills its slot', () => {
    expect(build({ ...HAIR_V2, keywords: EFFECT }).textures.normal_tex).toBe('second.ktx2');
    const bumped = build({ ...HAIR_V2, keywords: [...EFFECT, 'UseNormalMap'] });
    expect(bumped.params.use_effect_layers).toBe(0);
    expect(bumped.textures.normal_tex).toBeUndefined();
  });

  it('selects among the four UV sets, the second on M_Char_Com alone', () => {
    const colors = { SecondTex_UVSwitch: [0.1, 0.2, 0, 1], Sparkle_UV_Switch: [0, 0, 1, 0] };
    const keywords = [...EFFECT, 'UseSparkle'];
    expect(build({ colors, keywords }).params).toMatchObject({
      use_second: 1,
      second_uv_select: [0.1, 0.2, 0, 1],
    });
    expect(build({ shader: 'M_CharV2_Com', colors, keywords }).params).toMatchObject({
      use_second: 1,
      second_uv_select: [0.1, 0, 0, 1],
      use_sparkle: 1,
      sparkle_uv: [0, 0, 1, 0],
    });
  });

  it('masks the sparkle by UV2 in LegacyMode alone', () => {
    const v2 = { shader: 'M_CharV2_Com', floats: { SparkleMaskUseUV2: 1 } };
    expect(build({ ...v2, keywords: ['UseSparkle'] }).params.sparkle_mask_uv2).toBe(0);
    expect(build({ ...v2, keywords: ['UseSparkle', 'LegacyMode'] }).params.sparkle_mask_uv2).toBe(
      1,
    );
  });

  it('masks by the channel the material was compiled with', () => {
    const channel = (name: string) =>
      build({ keywords: EFFECT, source: `/Game/${name}.${name}` }).params;
    expect(channel('MI_R5Knife502Md20001').effect_mask_channel).toEqual([1, 0, 0, 0]);
    expect(channel('MI_R2T1DaniyaMd10011Hair01').effect_mask_channel).toEqual([0, 0, 0, 1]);
    expect(channel('MI_R5Device510Md20001').effect_mask_split).toBe(1);
    const vector = build({
      keywords: [...EFFECT, 'UseVectorMaskChannel'],
      colors: { EffectMaskChannel_Vector: [0, 1, 0, 0] },
    });
    expect(vector.params.effect_mask_channel).toEqual([0, 1, 0, 0]);
  });

  it('reads metal and roughness of a Special material from its scalars without 使用PBRMask', () => {
    const special = {
      shader: 'M_Char_Com_Special',
      floats: { Roughness: 0.3, Metalllic: 0.8, PBRRate: 0.5 },
    };
    const scalars = build({ ...special, keywords: ['UseStarrySky'] });
    expect(scalars.params).toMatchObject({
      use_starry_sky: 1,
      surface_scalars: [1, 0.3, 0.8, 0],
      pbr_rate: 0.5,
    });
    expect(scalars.textures.sparkle_tex).toBe('sparkle.ktx2');
    expect(build({ ...special, keywords: ['使用PBRMask'] }).params.surface_scalars).toBeUndefined();
  });

  it('binds the fur relief where the strand mask and the second pattern leave room', () => {
    const fur = {
      shader: 'M_CharV2_Com',
      textures: {
        ...TEXTURES,
        HeightMap: 'height.ktx2',
        FlowmapMap: 'flow.ktx2',
        Fur_Tex: 'strands.ktx2',
      },
    };
    const under = build({ ...fur, keywords: ['UseFurryParallax', ...EFFECT] });
    expect(under.params.use_fur_relief).toBe(1);
    expect(under.textures).toMatchObject({
      fur_tex: 'height.ktx2',
      sparkle_tex: 'flow.ktx2',
      height_light_tex: 'second.ktx2',
    });

    const cards = build({ ...fur, keywords: ['UseFurryParallax', 'UseFurry'] });
    expect(cards.textures).toMatchObject({
      fur_tex: 'strands.ktx2',
      height_light_tex: 'height.ktx2',
      sparkle_tex: 'flow.ktx2',
    });

    const full = build({ ...fur, keywords: ['UseFurryParallax', 'UseFurry', ...EFFECT] });
    expect(full.params).toMatchObject({ use_fur_relief: 0, use_second: 1 });
  });
});
