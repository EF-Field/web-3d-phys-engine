import { describe, expect, it } from 'vitest';
import type { RenderMaterialOverride } from '@renderer/frame/types';
import {
  createHGRPMaterialFromPreset,
  HGRP_MATERIAL_PARAMS_LAYOUT,
  hgrpApplyMaterialOverride,
  hgrpColorParamValue,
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
});
