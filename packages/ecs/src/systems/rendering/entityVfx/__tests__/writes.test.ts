import type {
  EntityVfxAdditive,
  EntityVfxDissolve,
  EntityVfxSetParams,
} from '@renderer/assets/vfx/entityTypes';
import { mat4, vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import type { EntityVfxPlayback } from '../playback';
import { additiveWrites, cutoffFrame, dissolveWrites, setParamsWrites } from '../writes';
import { additive, dissolve, ramp, setParams } from './fixtures';

const playing = <E extends EntityVfxDissolve | EntityVfxAdditive | EntityVfxSetParams>(
  effect: E,
  playAt = 0,
  endAt?: number,
  finalAt?: number,
): EntityVfxPlayback & { effect: E } => ({ name: effect.name, effect, playAt, endAt, finalAt });

const bounds = { min: vec3.fromValues(-1, 0, -1), max: vec3.fromValues(1, 2, 1) };

describe('cutoffFrame', () => {
  it('spans the bounds along the direction, turned by the entity when local', () => {
    // Rotated a quarter turn about z and scaled 2: local up points along world -x, length 2
    const world = mat4.fromRotationTranslationScale(
      mat4.create(),
      [0, 0, Math.SQRT1_2, Math.SQRT1_2],
      [5, 0, 0],
      [2, 2, 2],
    );
    const cutoff = {
      autoBounds: true,
      absoluteBounds: 3,
      localDirection: true,
      direction: [0, 1, 0] as [number, number, number],
    };
    const frame = cutoffFrame(cutoff, world, bounds);
    expect([...frame.direction].map((v) => Math.round(v * 1e6) / 1e6 + 0)).toEqual([-2, 0, 0]);
    expect(frame.min).toBeCloseTo(-2);
    expect(frame.max).toBeCloseTo(2);

    const absolute = cutoffFrame(
      { ...cutoff, autoBounds: false, localDirection: false },
      world,
      bounds,
    );
    expect(absolute.min).toBeCloseTo(0);
    expect(absolute.max).toBeCloseTo(3);
  });
});

describe('dissolveWrites', () => {
  const frame = { min: 0, max: 2, direction: vec3.fromValues(0, 1, 0) };

  it('turns on the keyword and moves the cutoff plane up the bounds over the start', () => {
    const w = dissolveWrites(playing(dissolve()), 0.3, frame, { id: 'tex.png', srgb: true });
    expect(w.keywords).toEqual(['VFX_CHARACTER_DISSOLVE']);
    expect(w.floats).toMatchObject({
      _UseDissolve: 0,
      _UseCutOff: 1,
      _DissolveScheduleOffset: 0.5,
      _DissolveEdgeSharp: 1,
      _DissolveEmissiveEdge: 0.05,
      _DissolveUseViewUV: 0,
    });
    expect(w.floats._CutOffPosY).toBeCloseTo(1);
    expect(w.vectors._CutOffDirection).toEqual([0, 1, 0, 0]);
    expect(w.vectors._DissolveEmissiveColor).toEqual([766.9961, 766.9961, 766.9961, 1]);
    expect(w.textures._DissolveTex).toBe('tex.png');
    expect(w.textureSrgb).toEqual({ _DissolveTex: true });
    // Looping on past the start: the start's end, held against this frame's bounds
    expect(dissolveWrites(playing(dissolve()), 5, frame, undefined).floats._CutOffPosY).toBeCloseTo(
      2,
    );
  });

  it('drives the schedule offset by the dissolve curve without a cutoff, and layers the end over it', () => {
    const effect = dissolve({
      cutoff: null,
      loop: false,
      useEndCurve: true,
      endDuration: 1,
      end: { dissolve: { kind: 'const', value: 0.9 }, cutoff: ramp },
    });
    const w = dissolveWrites(playing(effect), 0.15, undefined, undefined);
    expect(w.floats._UseDissolve).toBe(1);
    expect(w.floats._UseCutOff).toBe(0);
    expect(w.floats._DissolveScheduleOffset).toBeCloseTo(0.25);
    expect(w.floats._CutOffPosY).toBeUndefined();
    expect(
      dissolveWrites(playing(effect, 0, 0.6), 0.7, undefined, undefined).floats
        ._DissolveScheduleOffset,
    ).toBe(0.9);
  });
});

describe('additiveWrites', () => {
  it('fades the overlay by the opacity curve and clamps a Range curve', () => {
    const effect = additive({
      start: {
        opacity: ramp,
        dissolve: ramp,
        scan: ramp,
        cutoff: ramp,
        custom: [
          {
            property: '_Intensity',
            kind: 'float',
            curve: { kind: 'const', value: 5 },
            range: [0, 2],
          },
        ],
      },
    });
    const w = additiveWrites(playing(effect), 0.36, undefined);
    expect(w.floats._TintColorAlpha).toBeCloseTo(0.5);
    expect(w.floats._VFXColorAlpha).toBeCloseTo(0.5);
    expect(w.floats._Intensity).toBe(2);
    // Dissolve and scan curves only when their flags are on
    expect(w.floats._DissolveScheduleOffset).toBeUndefined();
    expect(w.floats._ScanLineSchedule).toBeUndefined();
  });

  it('writes nothing without a material instance, and the vertex color switch with one', () => {
    expect(
      additiveWrites(playing(additive({ useStartCurve: false })), 0.1, undefined).floats,
    ).toEqual({});
    const w = additiveWrites(
      playing(additive({ useStartCurve: false, vertColorFromPreset: true })),
      0.1,
      undefined,
    );
    expect(w.floats).toEqual({ _DisableParticleInstanceColor: 1 });
  });

  it('writes a Texture curve as the property _ST', () => {
    const one = { kind: 'const', value: 1 } as const;
    const effect = additive({
      start: {
        opacity: ramp,
        dissolve: ramp,
        scan: ramp,
        cutoff: ramp,
        custom: [{ property: '_MaskTex', kind: 'textureST', curves: [one, one, ramp, one] }],
      },
    });
    expect(additiveWrites(playing(effect), 0.72, undefined).vectors._MaskTex_ST).toEqual([
      1, 1, 1, 1,
    ]);
  });
});

describe('setParamsWrites', () => {
  it('sends the vectors through the mask and the floats to every renderer', () => {
    const { masked, everyRenderer } = setParamsWrites(playing(setParams()), 0.5);
    expect(masked.vectors._TintColor).toEqual([0.25, 0.25, 0.25, 0.25]);
    expect(masked.floats).toEqual({});
    expect(everyRenderer.floats._DissolveScheduleOffset).toBeCloseTo(0.5);
    expect(everyRenderer.vectors).toEqual({});
  });

  it('holds the Start curves where they ended and writes the End curves at 1 once final', () => {
    const effect = setParams({
      end: [{ property: '_TintColorIntensity', kind: 'float', curve: ramp }],
    });
    const { everyRenderer } = setParamsWrites(playing(effect, 0, 1, 2), 5);
    expect(everyRenderer.floats._DissolveScheduleOffset).toBeCloseTo(1);
    expect(everyRenderer.floats._TintColorIntensity).toBeCloseTo(1);
  });
});
