import { describe, expect, it } from 'vitest';
import { isWuwaAsset, wuwaCharacters } from '../manifest';

describe('wuwa manifest', () => {
  it('takes the cooked contract files and nothing of the export side', () => {
    expect(isWuwaAsset('Changli/Changli.glb')).toBe(true);
    expect(isWuwaAsset('Changli/preset.json')).toBe(true);
    expect(isWuwaAsset('Changli/clips/index.json')).toBe(true);
    expect(isWuwaAsset('Changli/clips/Stand2.glb')).toBe(true);
    expect(isWuwaAsset('_materials/M_Char_Com.json')).toBe(true);
    expect(isWuwaAsset('_textures/Aki/Character/T_Face_D.ktx2')).toBe(true);
    expect(isWuwaAsset('Changli/attachments/Sword/Sword.glb')).toBe(true);
    expect(isWuwaAsset('_attachments/Hulu/preset.json')).toBe(true);
    expect(isWuwaAsset('Changli/materials.json')).toBe(false);
    expect(isWuwaAsset('Changli/textures/T_Face_D.png')).toBe(false);
    expect(isWuwaAsset('roster.json')).toBe(true);
    expect(isWuwaAsset('characters.json')).toBe(false);
  });

  it('pairs each character with its preset, by path', () => {
    const manifest = {
      files: {
        'B/B.glb': '/a/B/B.glb',
        'A/A.glb': '/a/A/A.glb',
        'A/preset.json': '/a/A/preset.json',
        '_textures/x.ktx2': '/a/_textures/x.ktx2',
      },
    };
    expect(wuwaCharacters(manifest)).toEqual([
      { id: 'A', model: 'A/A.glb', preset: 'A/preset.json', clips: undefined, label: {} },
    ]);
  });
});
