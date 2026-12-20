import { describe, expect, it } from 'vitest';
import type { CutsceneCameraPose } from '../../cutscene/types';
import { createCameraPose } from '../pose';
import { sampleCameraTrack, type CameraTrack } from '../track';

const track = (focus?: CameraTrack['focus']): CameraTrack => ({
  sampleRate: 1,
  frameCount: 2,
  position: new Float32Array(6),
  rotation: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1]),
  fov: null,
  focus,
});

function focusAt(focus: CameraTrack['focus'], time: number): CutsceneCameraPose['focus'] {
  const out: CutsceneCameraPose = createCameraPose();
  sampleCameraTrack(track(focus), time, out);
  return out.focus;
}

describe('a camera track’s focus', () => {
  it('is the lens’ between its frames', () => {
    const lens = {
      distance: new Float32Array([2, 4]),
      aperture: new Float32Array([2, 2]),
      focalLength: new Float32Array([50, 80]),
    };
    expect(focusAt(lens, 0.5)).toEqual({ distance: 3, aperture: 2, focalLength: 65 });
  });

  it('is one range throughout, and none where it sets none', () => {
    const range = { far: { start: 5, end: 20, radius: 0.005 } };
    expect(focusAt(range, 0)).toEqual(range);
    expect(focusAt(range, 1)).toEqual(range);
    expect(focusAt(undefined, 0)).toBeUndefined();
  });

  it('is a range at either end, each number constant or between its frames', () => {
    const near = { start: 4, end: 12, radius: 0.005 };
    const far = {
      start: new Float32Array([9, 3]),
      end: new Float32Array([15, 5]),
      radius: new Float32Array([0, 0.5]),
    };
    expect(focusAt({ near }, 0.5)).toEqual({ near });
    expect(focusAt({ near, far }, 0)).toEqual({ near, far: { start: 9, end: 15, radius: 0 } });
    expect(focusAt({ near, far }, 0.5)).toEqual({ near, far: { start: 6, end: 10, radius: 0.25 } });
  });
});
