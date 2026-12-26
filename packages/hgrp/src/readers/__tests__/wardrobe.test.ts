import { describe, expect, it } from 'vitest';
import { hgrpAssetKind } from '../../assets/manifest';
import { followsHGRPBody, hgrpSkinMatch } from '../wardrobe';

describe('hgrp wardrobe', () => {
  it('follows the main skeleton and leaves a worn model its own joints', () => {
    expect(['Root', 'Bip001', 'Bip001_L_Hand'].every(followsHGRPBody)).toBe(true);
    expect(followsHGRPBody('LeftClothSkirtA01')).toBe(false);
  });

  it('matches a worn skin to the wearer through the display-encoded base colour', () => {
    // The same tone leaves the colour as it is
    const same = hgrpSkinMatch([1, 0.5, 1, 1], [0.6, 0.4, 0.3], [0.6, 0.4, 0.3]);
    [1, 0.5, 1, 1].forEach((channel, k) => expect(same[k]).toBeCloseTo(channel, 6));
    // Half the light is 0.735 encoded
    const [r] = hgrpSkinMatch([1, 1, 1, 1], [0.3, 0.4, 0.3], [0.6, 0.4, 0.3]);
    expect(r).toBeCloseTo(0.7354, 3);
  });

  it('publishes a wardrobe as kinds of its own', () => {
    expect(hgrpAssetKind('yvonne/wardrobe.json')).toBe('wardrobeBody');
    expect(hgrpAssetKind('_wardrobe/yvonne/index.json')).toBe('wardrobeIndex');
    expect(hgrpAssetKind('_wardrobe/yvonne/azur_1/azur_1.glb')).toBe('wardrobeModel');
    expect(hgrpAssetKind('_wardrobe/yvonne/azur_1/preset.json')).toBe('wardrobeModel');
    expect(hgrpAssetKind('_wardrobe/textures/0123abcd.png')).toBe('wardrobeTexture');
  });
});
