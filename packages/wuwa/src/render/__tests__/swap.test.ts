import { describe, expect, it } from 'vitest';
import type { WuwaMaterialSwap, WuwaPreset, WuwaPresetMaterial } from '../../formats/preset';
import { wuwaSwappedPreset } from '../material/swap';

const material = (
  kind: WuwaPresetMaterial['kind'],
  shadingModel = 'MSM_ToonCommon',
  shader = 'M_Char_Com',
): WuwaPresetMaterial => ({
  shader,
  kind,
  state: { shadingModel, blendMode: 'BLEND_Opaque', twoSided: false, alphaCutoff: 0.3333 },
  textures: {},
  floats: {},
  colors: {},
});

const preset: WuwaPreset = {
  schemaVersion: 2,
  character: 'Test',
  sections: [
    { index: 0, node: '0_MI_Bangs', passes: ['MI_Bangs', 'OL_Bangs', 'FS_Face'], castShadow: true },
    { index: 1, node: '1_MI_Face', passes: ['MI_Face', 'OL_Face'], castShadow: true },
    { index: 2, node: '2_MI_Up', passes: ['MI_Up', 'OL_Up'], castShadow: true },
  ],
  materials: {
    MI_Bangs: material('main', 'MSM_ToonHair'),
    OL_Bangs: material('outline', 'MSM_Unlit', 'M_CharacterOutline'),
    FS_Face: material('faceShadow', 'MSM_Unlit', 'M_FaceShadowMesh'),
    MI_Face: material('main', 'MSM_ToonFace'),
    OL_Face: material('outline', 'MSM_Unlit', 'M_CharacterOutline'),
    MI_Up: material('main'),
    OL_Up: material('outline', 'MSM_Unlit', 'M_CharacterOutline'),
  },
  variants: {
    MI_Up02: material('main'),
    MI_Up02_OL: material('outline', 'MSM_Unlit', 'M_CharacterOutline'),
    FS_Face02: material('faceShadow', 'MSM_Unlit', 'M_FaceShadowMesh'),
  },
};

const swap = (slots: WuwaMaterialSwap['slots']): WuwaMaterialSwap => ({
  controller: 'DA_Test',
  apply: 'ReplaceBaseMaterials',
  dataType: 'Runtime',
  time: { start: 0, loop: 0, end: 0 },
  keep: false,
  slots,
  triggers: [],
});

describe('wuwaSwappedPreset', () => {
  it('puts variants and other slots in place, changing only their sections', () => {
    const {
      preset: swapped,
      changed,
      skipped,
    } = wuwaSwappedPreset(preset, swap({ MI_Up: 'MI_Up02', OL_Up: { slot: 'OL_Face' } }));
    expect(swapped.materials.MI_Up).toBe(preset.variants!.MI_Up02);
    expect(swapped.materials.OL_Up).toBe(preset.materials.OL_Face);
    expect(swapped.materials.MI_Face).toBe(preset.materials.MI_Face);
    expect(changed).toEqual(['MI_Up']);
    expect(skipped).toEqual([]);
    expect(preset.materials.MI_Up).not.toBe(swapped.materials.MI_Up);
  });

  it('keeps the slots an external or missing material names', () => {
    const { changed, skipped } = wuwaSwappedPreset(
      preset,
      swap({ OL_Up: { external: 'MI_Ghost_OL' }, MI_Up: 'MI_Missing', MI_Nope: 'MI_Up02' }),
    );
    expect(changed).toEqual([]);
    expect(skipped.map(({ slot }) => slot)).toEqual(['OL_Up', 'MI_Up', 'MI_Nope']);
  });

  it('keeps the slot whose new main material the family does not draw', () => {
    const starHair = material('main', 'MSM_ToonHair', 'M_Char_Younuo_StarHair');
    const withStarHair = { ...preset, variants: { ...preset.variants, MI_StarHair: starHair } };
    const moonHair = swap({ MI_Bangs: 'MI_StarHair', MI_Up: 'MI_Up02' });
    const swapped = wuwaSwappedPreset(withStarHair, moonHair);
    const { changed, skipped } = swapped;
    expect(swapped.preset.materials.MI_Bangs).toBe(preset.materials.MI_Bangs);
    expect(skipped.map(({ slot }) => slot)).toEqual(['MI_Bangs']);
    expect(changed).toEqual(['MI_Up']);
  });

  it('rebuilds the face a swapped bangs shadow falls on', () => {
    const { changed } = wuwaSwappedPreset(preset, swap({ FS_Face: 'FS_Face02' }));
    expect(changed).toEqual(['MI_Bangs', 'MI_Face']);
  });
});
