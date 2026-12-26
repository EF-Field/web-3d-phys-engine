import { describe, expect, it, vi } from 'vitest';
import { LightData, LightType } from '@renderer/frame/types';
import { MaterialFamilies } from '@renderer/webGPU/core/materialFamily';
import { packSceneLights, SCENE_LIGHT_FLOATS } from '@renderer/webGPU/renderer/sceneLights';
import { createHGRPMaterialFamily } from '../family';
import { countHGRPLights } from '../lights';
import { createHGRPRenderSettings } from '../settings';

// The HGRP family's layout tables read the WebGPU flag constants at import
vi.hoisted(() => {
  Object.assign(globalThis, { GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 } });
});

function light(nprType: number, weight: number): LightData {
  return {
    type: LightType.SPOT,
    position: [1, 2, 3],
    direction: [0, 0, 1],
    color: [1, 0.5, 0.25],
    intensity: 2,
    weight,
    castShadow: false,
    range: 4,
    innerCone: 60,
    outerCone: 120,
    shading: {
      type: nprType,
      params: [0.8, 0.1, 0.2, 0.3],
      falloffExponent: -1,
      specularIntensity: 1,
    },
  };
}

describe('the HGRP light rig in the punctual light buffer', () => {
  it('packs the HGRP lights, a group fade scaling the color and a fog alpha', () => {
    const settings = createHGRPRenderSettings();
    settings.lights.enabled = true;
    settings.lights.types.fog = true;
    const families = new MaterialFamilies([createHGRPMaterialFamily(settings)]);
    const out = new Float32Array(SCENE_LIGHT_FLOATS * 4);
    const plain: LightData = { ...light(0, 1), shading: undefined };
    const lights = [light(1, 0.5), plain, light(4, 0.5)];
    expect(packSceneLights(out, lights, families)).toEqual({ family: 2, scenery: 0 });
    expect(countHGRPLights(settings.lights, lights)).toBe(2);
    expect(Array.from(out.subarray(0, 7))).toEqual([1, 2, 3, 4, 1, 0.5, 0.25]);
    expect(out[7]).toBeCloseTo(1 / (Math.cos(Math.PI / 6) - 0.5));
    expect(out[11]).toBeCloseTo(0.5);
    expect(Array.from(out.subarray(12, 15))).toEqual([-1, 1, 1]);
    expect(out[16]).toBeCloseTo(0.8);
    // The fog light's alpha fades with it
    expect(out[SCENE_LIGHT_FLOATS + 16]).toBeCloseTo(0.4);
  });

  it('packs a light of the scenery after the rig, at its own level', () => {
    const settings = createHGRPRenderSettings();
    settings.lights.enabled = true;
    settings.lights.intensityScale = 0.5;
    const families = new MaterialFamilies([createHGRPMaterialFamily(settings)]);
    const out = new Float32Array(SCENE_LIGHT_FLOATS * 4);
    const room: LightData = { ...light(0, 1), lightsScenery: true };
    const lamp: LightData = { ...room, shading: undefined };
    const counts = packSceneLights(out, [room, light(1, 1), lamp], families);
    expect(counts).toEqual({ family: 2, scenery: 2 });
    // The room's light once under the rig's scale, once as it is
    expect(out[4]).toBeCloseTo(1);
    expect(out[SCENE_LIGHT_FLOATS * 2 + 4]).toBeCloseTo(2);
    expect(out[SCENE_LIGHT_FLOATS * 3 + 4]).toBeCloseTo(2);
    settings.lights.enabled = false;
    expect(packSceneLights(out, [room], families)).toEqual({ family: 0, scenery: 1 });
  });

  it('packs nothing while the rig is off', () => {
    const settings = createHGRPRenderSettings();
    const families = new MaterialFamilies([createHGRPMaterialFamily(settings)]);
    const out = new Float32Array(SCENE_LIGHT_FLOATS);
    const none = { family: 0, scenery: 0 };
    expect(packSceneLights(out, [light(1, 1)], families)).toEqual(none);
    expect(countHGRPLights(settings.lights, [light(1, 1)])).toBe(0);
  });
});
