import type { VfxEffect, VfxLight } from '@renderer/assets/vfx/types';
import { type LightData, LightType } from '@renderer/frame/types';
import { mat4 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { effect, run, simulate } from './fixtures';

const HALF = Math.SQRT1_2;

function lit(light: Partial<VfxLight>, animate = false): VfxEffect {
  const fx = effect();
  fx.nodes.push({
    name: 'lamp',
    parent: 0,
    position: [0, 1, 0],
    // a quarter turn about y: +z becomes +x
    rotation: [0, HALF, 0, HALF],
    scale: [1, 1, 1],
    active: true,
  });
  fx.lights = [
    {
      node: 1,
      enabled: true,
      type: 'spot',
      color: [1, 0.5, 0],
      intensity: 4,
      range: 5,
      spotAngle: 30,
      innerSpotAngle: 20,
      specularIntensity: 1,
      shading: { type: 1, params: [-0.2, 0, 0, 0], falloffExponent: 2 },
      ...light,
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
        tracks: [{ node: 1, light: { intensity: [0, 10], params: [0, 0, 0, 0, 1, 0, 0, 0] } }],
      },
    ];
  }
  return fx;
}

function lightsAt(fx: VfxEffect, time: number, root = mat4.create()): LightData[] {
  const sim = run(simulate(fx), time, 60, root);
  const out: LightData[] = [];
  sim.lights(out);
  return out;
}

describe('effect lights', () => {
  it('places a spot at its node in world space, shining along the node +z', () => {
    const root = mat4.fromTranslation(mat4.create(), [10, 0, 0]);
    const [light] = lightsAt(lit({}), 0.1, root);
    expect(light.type).toBe(LightType.SPOT);
    if (light.type !== LightType.SPOT) return;
    expect(light.position[0]).toBeCloseTo(10);
    expect(light.position[1]).toBeCloseTo(1);
    expect(light.direction[0]).toBeCloseTo(1);
    expect(light.direction[2]).toBeCloseTo(0);
    expect([light.innerCone, light.outerCone, light.range]).toEqual([20, 30, 5]);
    expect(light.shading).toEqual({
      type: 1,
      params: [-0.2, 0, 0, 0],
      falloffExponent: 2,
      specularIntensity: 1,
    });
  });

  it('takes the fields its clip keys, and is off at intensity 0 or disabled', () => {
    const [light] = lightsAt(lit({}, true), 0.5);
    expect(light.intensity).toBeCloseTo(5);
    expect(light.shading?.params[0]).toBeCloseTo(0.5);
    expect(lightsAt(lit({}, true), 0)).toEqual([]);
    expect(lightsAt(lit({ enabled: false }), 0.1)).toEqual([]);
  });
});
