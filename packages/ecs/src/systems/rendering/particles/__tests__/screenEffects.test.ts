import type { VfxEffect } from '@renderer/assets/vfx/types';
import { noScreenEffects, type SceneScreenEffects } from '@renderer/frame/types';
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
});
