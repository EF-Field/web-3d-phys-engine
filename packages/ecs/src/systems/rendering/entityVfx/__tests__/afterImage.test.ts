import type { EntityVfxAfterImage } from '@renderer/assets/vfx/entityTypes';
import { describe, expect, it } from 'vitest';
import { afterImageCaptures, afterImageOutlineWrites, afterImageWrites } from '../afterImage';
import type { EntityVfxEvent } from '../playback';
import { ramp } from './fixtures';

// The shape of the export's only afterimage, ikut's P_ikut_ui_overview_start_01_canying2_asset
function afterImage(overrides: Partial<EntityVfxAfterImage> = {}): EntityVfxAfterImage {
  return {
    kind: 'afterImage',
    name: 'ghosts',
    priority: 0,
    rendererMask: -1,
    useScaledTime: false,
    loop: false,
    duration: 1.233333,
    useLoopCurve: false,
    loopDuration: 0,
    useEndCurve: false,
    endDuration: 0,
    cutoff: null,
    unsupported: [],
    timeMode: 1,
    timeInterval: 0.1,
    timeBurst: [1.7, 1.75, 1.8, 1.85, 1.9, 2],
    lifeTime: 0.5,
    preset: 'ghosts.preset.json',
    material: 'M_ghost',
    opacity: ramp,
    dissolve: { kind: 'const', value: 0 },
    custom: [],
    ...overrides,
  };
}

const call = (kind: 'play' | 'stop', at: number, force = false): EntityVfxEvent => ({
  kind,
  name: 'ghosts',
  at,
  helper: 0,
  force,
});

const times = (effect: EntityVfxAfterImage, calls: EntityVfxEvent[], now: number) =>
  afterImageCaptures(effect, calls, now).map((c) => +c.at.toFixed(3));

describe('afterImageCaptures', () => {
  it('captures at each burst time after the play and keeps a ghost for its lifetime', () => {
    const effect = afterImage();
    expect(times(effect, [call('play', 1)], 2.6)).toEqual([]);
    expect(times(effect, [call('play', 1)], 2.8)).toEqual([2.7, 2.75, 2.8]);
    // The first ghost fades out 0.5 s after its capture
    expect(times(effect, [call('play', 1)], 3.21)).toEqual([2.75, 2.8, 2.85, 2.9, 3]);
    expect(times(effect, [call('play', 1)], 3.6)).toEqual([]);
  });

  it('takes no capture after a stop, and a forced stop releases the ghosts left', () => {
    const effect = afterImage();
    expect(times(effect, [call('play', 0), call('stop', 1.78)], 1.9)).toEqual([1.7, 1.75]);
    expect(times(effect, [call('play', 0), call('stop', 1.78, true)], 1.9)).toEqual([]);
  });

  it('restarts the schedule on a replay, leaving the earlier ghosts to fade', () => {
    const effect = afterImage({ timeBurst: [0, 0.2] });
    const captures = afterImageCaptures(effect, [call('play', 0), call('play', 0.1)], 0.35);
    expect(captures.map((c) => [c.playAt, c.index, c.at])).toEqual([
      [0, 0, 0],
      [0.1, 0, 0.1],
      [0.1, 1, 0.30000000000000004],
    ]);
  });

  it('captures every interval up to the duration in interval mode', () => {
    const effect = afterImage({ timeMode: 0, timeInterval: 0.5, duration: 1, lifeTime: 10 });
    expect(times(effect, [call('play', 0)], 5)).toEqual([0, 0.5, 1]);
    expect(times(afterImage({ ...effect, loop: true }), [call('play', 0)], 2.2)).toEqual([
      0, 0.5, 1, 1.5, 2,
    ]);
  });
});

describe('afterImageWrites', () => {
  it('writes the opacity curve at the ghost age over its lifetime into _TintColorAlpha', () => {
    const effect = afterImage();
    expect(afterImageWrites(effect, 0.25).floats._TintColorAlpha).toBeCloseTo(0.5);
    expect(afterImageWrites(effect, 2).floats._TintColorAlpha).toBeCloseTo(1);
    expect(afterImageWrites(effect, 0.25).floats._DissolveScheduleOffset).toBe(0);
    expect(afterImageWrites(afterImage({ renderQueue: 3500 }), 0.25).renderQueue).toBe(3500);
  });
});

describe('afterImageOutlineWrites', () => {
  it('evaluates opacityCurveOutline and customCurvesOutline for materialOutline', () => {
    const effect = afterImage({
      materialOutline: 'M_ghost_outline',
      opacityCurveOutline: { kind: 'curve', samples: [0.2, 1], scale: 1 },
      customCurvesOutline: [{ property: '_OutlineWidth', kind: 'float', curve: ramp }],
    });
    const out = afterImageOutlineWrites(effect, 0.25);
    expect(out.floats._TintColorAlpha).toBeCloseTo(0.6);
    expect(out.floats._OutlineWidth).toBeCloseTo(0.5);
  });
});
