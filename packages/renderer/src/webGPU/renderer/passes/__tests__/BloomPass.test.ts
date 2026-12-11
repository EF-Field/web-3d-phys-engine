import { describe, expect, it } from 'vitest';
import { srgbToLinear, unityGammaToLinear } from '../../../../math/color';
import { noScreenEffects } from '../../../../frame/types';
import { collectSortedScreenMaterials, sceneSettings } from '../../sceneSettings';
import {
  bloomSettings,
  packBloomParams,
  packBloomThreshold,
  resolveBloomChainParams,
} from '../BloomPass';
import { packDofParams } from '../DofPass';

describe('BloomPass uniform packing', () => {
  it('enables CHARACTER_MASK routing by default and packs scene + character thresholds', () => {
    const out = new Float32Array(12);
    packBloomParams(out);

    const expectedThresh = new Float32Array(4);
    packBloomThreshold(bloomSettings.threshold, expectedThresh, 0);
    expect(Array.from(out.subarray(0, 4))).toEqual(Array.from(expectedThresh));

    const expectedChar = new Float32Array(4);
    packBloomThreshold(
      bloomSettings.characterThreshold,
      expectedChar,
      0,
      bloomSettings.characterSoftness,
    );
    expect(Array.from(out.subarray(4, 8))).toEqual(Array.from(expectedChar));

    expect(out[8]).toBeCloseTo(bloomSettings.characterIntensity, 6);
    expect(out[9]).toBeCloseTo(bloomSettings.scatter, 6);
    expect(out[10]).toBeCloseTo(sceneSettings.exposure, 6);
    expect(out[11]).toBe(1.0);
  });

  it('disables CHARACTER_MASK routing (scalars.w = 0) when characterBloomEnabled is false', () => {
    const out = new Float32Array(12);
    packBloomParams(out, {
      active: true,
      characterBloomEnabled: false,
      threshold: 0.4,
      intensity: 0.1,
      priority: 1,
    });

    expect(out[11]).toBe(0.0);
    // Does not zero characterIntensity; CHARACTER_MASK is gated off via scalars.w
    expect(out[8]).toBeCloseTo(bloomSettings.characterIntensity, 6);
  });

  it('applies active character bloom gamma-to-linear threshold and intensity', () => {
    const out = new Float32Array(12);
    packBloomParams(out, {
      active: true,
      characterBloomEnabled: true,
      threshold: 0.9,
      intensity: 2.25,
      priority: 1,
    });

    expect(out[11]).toBe(1.0);
    expect(out[4]).toBeCloseTo(unityGammaToLinear(0.9), 5);
    expect(out[8]).toBeCloseTo(2.25, 6);
  });

  it('resolves Volume Bloom and VFXPPBloom additive overrides cleanly', () => {
    const std = resolveBloomChainParams({
      active: true,
      threshold: 1.2,
      scatter: 0.5,
      intensity: 0.8,
    });
    expect(std.threshold).toBeCloseTo(unityGammaToLinear(1.2), 5);
    expect(std.scatter).toBeCloseTo(0.5, 5);

    const out = new Float32Array(12);
    packBloomParams(out, undefined, {
      active: true,
      useAdditiveMode: true,
      threshold: 1.2,
      additiveThreshold: 0.6,
      additiveScatter: 0.8,
      additiveIntensity: 1.5,
    });
    expect(out[0]).toBeCloseTo(unityGammaToLinear(0.6), 5);
    expect(out[9]).toBeCloseTo(0.05 + 0.8 * 0.9, 5);
  });
});

describe('DofPass & multi-layer ScreenMaterials helpers', () => {
  it('packs thin-lens CoC scale and projection parameters for DofPass', () => {
    const out = new Float32Array(8);
    packDofParams(
      out,
      { active: true, focusDistance: 2.5, focalLength: 50, aperture: 2.8, maxBlurRadius: 12 },
      undefined,
      1080,
      1,
    );
    expect(out[0]).toBeCloseTo(2.5, 5);
    expect(out[1]).toBeGreaterThan(0);
    expect(out[2]).toBeCloseTo(12, 5);
    expect(out[3]).toBe(1);
  });

  it('sorts active screenMaterials by ascending priority and falls back to screenMaterial', () => {
    const effects = noScreenEffects();
    const dummyMat = { materialType: 'gltf' } as never;
    effects.screenMaterials = [
      {
        active: true,
        priority: 20,
        entityId: 2,
        materialKey: 'high',
        material: dummyMat,
        meshMode: 'triangle',
      },
      {
        active: false,
        priority: 1,
        entityId: 3,
        materialKey: 'off',
        material: dummyMat,
        meshMode: 'triangle',
      },
      {
        active: true,
        priority: 5,
        entityId: 1,
        materialKey: 'low',
        material: dummyMat,
        meshMode: 'grid6x6',
      },
    ];
    expect(collectSortedScreenMaterials(effects).map((m) => m.materialKey)).toEqual([
      'low',
      'high',
    ]);

    const fallback = noScreenEffects();
    fallback.screenMaterial = {
      active: true,
      entityId: 9,
      materialKey: 'single',
      material: dummyMat,
      meshMode: 'triangle',
    };
    expect(collectSortedScreenMaterials(fallback).map((m) => m.materialKey)).toEqual(['single']);
  });
});
