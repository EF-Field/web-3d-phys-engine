import type { VfxEffect } from '@renderer/assets/vfx/types';
import {
  type CameraData,
  noScreenEffects,
  type SceneScreenEffects,
} from '@renderer/frame/types';
import {
  cameraFollowLightDirection,
  effectiveCharacterLightDirection,
  packSceneLighting,
  SCENE_LIGHTING_BYTE_SIZE,
} from '@renderer/webGPU/renderer/sceneSettings';
import { mat4 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { effect, run, simulate } from './fixtures';

function blurred(animate: boolean): VfxEffect {
  const fx = effect();
  fx.nodes.push({
    name: 'pp',
    parent: 0,
    position: [0, 2, 0],
    rotation: [0, 0, 0, 1],
    scale: [1, 1, 1],
    active: true,
  });
  fx.screenEffects = [
    {
      kind: 'radialBlur',
      node: 1,
      enabled: true,
      intensity: 0.2,
      power: 2,
      averageSteps: false,
      centerOnNode: true,
    },
    {
      kind: 'vignette',
      node: 1,
      enabled: true,
      intensity: 0.4,
      color: [0, 0, 0],
      smoothness: 0.1,
      rounded: false,
    },
  ];
  if (animate) {
    fx.animations = [
      {
        clip: 'c',
        rate: 1,
        frames: 2,
        loop: false,
        speed: 1,
        tracks: [
          {
            node: 1,
            screenEffects: { radialBlur: { intensity: [0, 1] }, vignette: { enabled: [0, 0] } },
          },
        ],
      },
    ];
  }
  return fx;
}

function effectsAt(fx: VfxEffect, time: number, root = mat4.create()): SceneScreenEffects {
  const sim = run(simulate(fx), time, 60, root);
  const out = noScreenEffects();
  sim.screenEffects(out);
  return out;
}

describe('effect screen effects', () => {
  it('sets the blur centred on its node in world space, and the vignette', () => {
    const root = mat4.fromTranslation(mat4.create(), [10, 0, 0]);
    const out = effectsAt(blurred(false), 0.1, root);
    expect(out.radialBlur.intensity).toBeCloseTo(0.2);
    expect(out.radialBlur.power).toBe(2);
    expect(out.radialBlur.center).toEqual([10, 2, 0]);
    expect(out.vignette.intensity).toBeCloseTo(0.4);
    expect(out.chromaticAberration.intensity).toBe(0);
  });

  it('follows the fields a clip keys', () => {
    const out = effectsAt(blurred(true), 0.5);
    expect(out.radialBlur.intensity).toBeCloseTo(0.5, 1);
    expect(out.vignette.intensity).toBe(0);
  });

  it('keeps the most intense of a kind', () => {
    const out = noScreenEffects();
    out.radialBlur.intensity = 0.5;
    run(simulate(blurred(false)), 0.1, 60).screenEffects(out);
    expect(out.radialBlur.intensity).toBe(0.5);
    expect(out.vignette.intensity).toBeCloseTo(0.4);
  });

  it('resolves VFXPP priority winner-takes-all and newer-wins on tie', () => {
    const low = blurred(false);
    low.screenEffects![0] = {
      kind: 'radialBlur',
      node: 1,
      enabled: true,
      priority: 100,
      intensity: 0.9,
      power: 1,
      averageSteps: false,
      centerOnNode: false,
    };
    const high = blurred(false);
    high.screenEffects![0] = {
      kind: 'radialBlur',
      node: 1,
      enabled: true,
      priority: 220,
      intensity: 0.15,
      power: 2,
      averageSteps: true,
      centerOnNode: false,
    };
    const out = noScreenEffects();
    run(simulate(low), 0.1, 60).screenEffects(out);
    run(simulate(high), 0.1, 60).screenEffects(out);
    expect(out.radialBlur.intensity).toBeCloseTo(0.15);
    expect(out.radialBlur.priority).toBe(220);

    // Lower priority applied after higher priority must NOT overwrite it
    run(simulate(low), 0.1, 60).screenEffects(out);
    expect(out.radialBlur.intensity).toBeCloseTo(0.15);
    expect(out.radialBlur.priority).toBe(220);
  });

  it('resolves bwFlash, colorAdjustments, characterDirectionalLight, characterRimLight, and cutsceneEffect', () => {
    const fx = effect();
    fx.screenEffects = [
      {
        kind: 'bwFlash',
        node: 0,
        enabled: true,
        priority: 220,
        bwSceneLerp: 1,
        bwThreshold: 0.51,
        colorBias: 0,
        colorInverse: true,
        useFlashTex: false,
        centerPosition: [0, 0],
        flashTexTiling: [1, 1],
        flashTexOffset: [0, 0],
        flashTexSpeed: [0, 0],
        flashIntensity: [1, 1],
        useMaskTex: false,
        maskTexture: 'T_fx_mask_1002_M.png',
        maskTextureWrap: [1, 1],
        maskIntensity: 0,
        maskUsePolarUV: false,
        maskTexTiling: [1, 1],
        maskTexOffset: [0, 0],
        flashColor: [1, 1, 1],
        backGroundColor: [0, 0, 0],
      },
      {
        kind: 'colorAdjustments',
        node: 0,
        enabled: true,
        priority: 100,
        saturation: -50,
        color: [0.8, 0.9, 1],
      },
      {
        kind: 'characterRimLight',
        node: 0,
        enabled: true,
        priority: 300,
        rimLightColor: [0.5, 0.9, 1],
        rimAngle: 0.73,
        rimIntensity: 7,
        rimWidth: 0.49,
        rimFaceSuppression: 0,
        rimAlbedo: 0.45,
        rimMode: false,
        enableFaceRim: false,
        faceRimLightColor: [1, 1, 1],
        faceRimAngle: 0.1,
        faceRimIntensity: 1,
      },
    ];
    const out = effectsAt(fx, 0.1);
    expect(out.bwFlash?.active).toBe(true);
    expect(out.bwFlash?.colorInverse).toBe(true);
    expect(out.bwFlash?.maskTextureWrap).toEqual([1, 1]);
    expect(out.colorAdjustments?.saturation).toBeCloseTo(-50);
    expect(out.characterRimLight?.rimIntensity).toBeCloseTo(7);
  });

  it('packs SceneLighting character directional, rim, and eye lighting overrides', () => {
    const def = packSceneLighting();
    expect(def.byteLength).toBe(SCENE_LIGHTING_BYTE_SIZE);
    // Default studio constants: light_dir.w=0, rampBias=-0.4, spec=1, shadowMul=0.8, lightingMul=0.9
    expect(def[3]).toBe(0);
    expect(def[64]).toBeCloseTo(-0.4);
    expect(def[65]).toBeCloseTo(1);
    expect(def[66]).toBeCloseTo(0.8);
    expect(def[67]).toBeCloseTo(0.9);
    expect(def[71]).toBe(0);

    const effects = noScreenEffects();
    effects.characterDirectionalLight = {
      active: true,
      priority: 300,
      direction: [0, 1, 0],
      lightColor: [0.75, 0.7, 1.0],
      skinLightColor: [0.8, 0.75, 1.0],
      intensity: 1.0,
      contrast: 0.5,
      specularIntensity: 0.0,
      rampBias: 0.0,
      faceSdfBias: 0.15,
      selfShadowRealisticMode: true,
      ignoreSceneShadow: true,
      customShadowTint: false,
      customShadowTintColor: [1, 1, 1],
      customShadowSkinTintColor: [1, 1, 1],
      eyeBaseLight: 1,
      eyeHighlight: 0,
      eyeScatterLight: 0,
      ignoreSceneAdditionalLights: true,
      ignoreSceneEnv: true,
    };
    effects.characterRimLight = {
      active: true,
      priority: 300,
      rimLightColor: [0.35, 0.5, 1.0],
      rimAngle: 0.782,
      rimIntensity: 2.0,
      rimWidth: 0.8,
      rimFaceSuppression: 0.25,
      rimAlbedo: 0.0,
      rimMode: true,
      enableFaceRim: true,
      faceRimLightColor: [0.8, 0.84, 1.0],
      faceRimAngle: 0.33,
      faceRimIntensity: 3.0,
    };

    const packed = packSceneLighting(undefined, 7, undefined, 0, undefined, effects);
    // light_dir.w = 1 (override active); ignoreSceneEnv sets env_intensity = 1.0 (never 0)
    expect(packed[3]).toBe(1);
    expect(packed[4]).toBeCloseTo(0.75);
    expect(packed[5]).toBeCloseTo(0.7);
    expect(packed[6]).toBeCloseTo(1.0);
    expect(packed[7]).toBeCloseTo(1.0);
    // VFX light count is preserved (scene lights filtered earlier in WebGPURenderSystem)
    expect(packed[11]).toBe(7);
    // char_light_params: rampBias=0 (replaces -0.4), spec=0, contrast=0.5 (direct), intensity=1.0
    expect(packed[64]).toBeCloseTo(0);
    expect(packed[65]).toBeCloseTo(0);
    expect(packed[66]).toBeCloseTo(0.5);
    expect(packed[67]).toBeCloseTo(1.0);
    // AutoTintColor lifts value to 2/(2-S) >= 1 so shadow tint never darkens
    expect(packed[70]).toBeGreaterThan(1.0);
    expect(packed[71]).toBe(1);
    // Skin light color & faceSdfBias & rimFaceSuppression
    expect(packed[72]).toBeCloseTo(0.8);
    expect(packed[75]).toBeCloseTo(0.15);
    expect(packed[79]).toBeCloseTo(0.25);
    // AutoRim uses raw Color * intensity (no srgbToLinear crush)
    expect(packed[80]).toBeCloseTo(0.7);
    expect(packed[81]).toBeCloseTo(1.0);
    expect(packed[82]).toBeCloseTo(2.0);
    // Face rim vector azimuth/cosine layout: z = -cos(0.33 * pi) < 0
    expect(packed[91]).toBeCloseTo(-Math.cos(0.33 * Math.PI));
    // char_eye_params: (eyeBaseLight, eyeHighlight, eyeScatterLight, selfShadowRealisticMode)
    expect(packed[92]).toBeCloseTo(1);
    expect(packed[93]).toBeCloseTo(0);
    expect(packed[94]).toBeCloseTo(0);
    expect(packed[95]).toBe(1);
    // Default char_eye_params = (0, 0, 0, 0) (neutral additive eye boost)
    expect([def[92], def[93], def[94], def[95]]).toEqual([0, 0, 0, 0]);
  });

  it('supports HGCharacterVolume CameraFollow direction, tints, and CDL priority override', () => {
    // Camera at +Z looking toward -Z: right = +X, up = +Y, back = +Z
    const camera = {
      viewMatrix: new Float32Array(16),
      projectionMatrix: new Float32Array(16),
      viewProjectionMatrix: new Float32Array(16),
      inverseViewMatrix: new Float32Array([
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        0, 0, 3, 1,
      ]),
      inverseProjectionMatrix: new Float32Array(16),
      position: [0, 0, 3],
      target: [0, 0, 0],
      forward: [0, 0, -1],
      up: [0, 1, 0],
      right: [1, 0, 0],
      aspect: 1,
      near: 0.1,
      far: 100,
    } satisfies CameraData;

    const dir = cameraFollowLightDirection(camera, [32, -10]);
    expect(dir[1]).toBeCloseTo(Math.sin((32 * Math.PI) / 180), 5);
    expect(dir[2]).toBeGreaterThan(0);

    const effects = noScreenEffects();
    effects.characterVolume = {
      active: true,
      priority: 10,
      charMainLightControl: true,
      charMainLightMode: 1,
      cameraFollowBias: [32, -10],
      envLightMultiplier: 0.55,
      envShadowMultiplier: 0.8,
      rampBias: -0.1,
      skinLightColor: [1.0, 0.922, 0.889],
      shadowTintColor: [0.662, 0.748, 1.0],
      skinShadowTintColor: [1.0, 0.451, 0.451],
      ambientBaseIntensity: 1.0,
    };
    const packedVol = packSceneLighting(undefined, 0, undefined, 0, undefined, effects, camera);
    expect(packedVol[0]).toBeCloseTo(dir[0], 5);
    expect(packedVol[1]).toBeCloseTo(dir[1], 5);
    expect(packedVol[2]).toBeCloseTo(dir[2], 5);
    expect(packedVol[7]).toBeCloseTo(1.0, 5);
    expect(packedVol[64]).toBeCloseTo(-0.1, 5);
    expect(packedVol[66]).toBeCloseTo(0.55, 5);
    expect(packedVol[71]).toBe(1); // custom shadow tint active

    // Higher-priority CDL overrides volume direction and parameters
    effects.characterDirectionalLight = {
      active: true,
      priority: 300,
      direction: [0, 1, 0],
      lightColor: [1, 1, 1],
      skinLightColor: [1, 1, 1],
      intensity: 1,
      contrast: 0.6,
      specularIntensity: 1,
      rampBias: 0,
      faceSdfBias: 0,
      selfShadowRealisticMode: false,
      ignoreSceneShadow: false,
      customShadowTint: false,
      customShadowTintColor: [1, 1, 1],
      customShadowSkinTintColor: [1, 1, 1],
      eyeBaseLight: 1,
      eyeHighlight: 1,
      eyeScatterLight: 1,
      ignoreSceneAdditionalLights: false,
      ignoreSceneEnv: false,
    };
    expect(effectiveCharacterLightDirection(effects, camera)).toEqual([0, 1, 0]);
  });

  it('evaluates VFXSequenceFrame _MainTex_ST and VFXFollowBoneTool', () => {
    const fx = effect();
    fx.nodes.push(
      {
        name: 'bone',
        parent: 0,
        position: [3, 4, 5],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
        active: true,
      },
      {
        name: 'follower',
        parent: 0,
        position: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        scale: [2, 2, 2],
        active: true,
      },
    );
    fx.followBones = [{ node: 2, targetNode: 1, followRotation: true }];
    fx.sequenceFrames = [
      {
        node: 2,
        rowCount: 2,
        colCount: 2,
        autoPlayBack: false,
        firstFrame: 0,
        displayFrame: 2,
        playSpeed: 1,
        playFPS: 0,
        extendUV: 0,
      },
    ];
    const sim = run(simulate(fx), 0.1, 60);
    const outMat = mat4.create();
    sim.nodeToRoot(2, outMat);
    expect([outMat[12], outMat[13], outMat[14]]).toEqual([3, 4, 5]);
    const ov = sim.meshMaterialOverride(2);
    expect(ov?.mainTexST?.[0]).toBeCloseTo(0.5);
    expect(ov?.mainTexST?.[1]).toBeCloseTo(0.5);
  });

  it('prevents lower-priority CharacterVolume ambient leakage when CDL wins and animates rimFaceSuppression', () => {
    const effects = noScreenEffects();
    effects.characterVolume = {
      active: true,
      priority: 100,
      charMainLightControl: false,
      envLightMultiplier: 0.35,
      ambientBaseIntensity: 0.25,
    };
    effects.characterDirectionalLight = {
      active: true,
      priority: 200,
      direction: [0, 1, 0],
      lightColor: [1, 1, 1],
      skinLightColor: [1, 1, 1],
      intensity: 1,
      contrast: 0.8,
      specularIntensity: 1,
      rampBias: -0.4,
      faceSdfBias: 0,
      selfShadowRealisticMode: false,
      ignoreSceneShadow: false,
      customShadowTint: false,
      customShadowTintColor: [1, 1, 1],
      customShadowSkinTintColor: [1, 1, 1],
      eyeBaseLight: 0,
      eyeHighlight: 0,
      eyeScatterLight: 0,
      ignoreSceneAdditionalLights: false,
      ignoreSceneEnv: false,
    };
    const packed = packSceneLighting(undefined, 0, undefined, 0, undefined, effects);
    // Lower-priority CV's ambientBaseIntensity (0.25) and envLightMultiplier (0.35) must NOT leak when CDL wins
    expect(packed[7]).toBeCloseTo(0.5, 5);
    expect(packed[66]).toBeCloseTo(0.8, 5);

    const rimFx = effect();
    rimFx.nodes.push({
      name: 'rim',
      parent: 0,
      position: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
      active: true,
    });
    rimFx.screenEffects = [
      {
        kind: 'characterRimLight',
        node: 1,
        enabled: true,
        rimLightColor: [1, 1, 1],
        rimAngle: 0,
        rimIntensity: 1,
        rimWidth: 0.5,
        rimFaceSuppression: 0.1,
        rimAlbedo: 0,
        rimMode: false,
        enableFaceRim: false,
        faceRimLightColor: [1, 1, 1],
        faceRimAngle: 0,
        faceRimIntensity: 0,
      },
    ];
    rimFx.animations = [
      {
        clip: 'c',
        rate: 1,
        frames: 2,
        loop: false,
        speed: 1,
        tracks: [{ node: 1, screenEffects: { characterRimLight: { rimFaceSuppression: [0.1, 0.9] } } }],
      },
    ];
    const out = effectsAt(rimFx, 0.5);
    expect(out.characterRimLight?.rimFaceSuppression).toBeCloseTo(0.5, 4);
  });
});
