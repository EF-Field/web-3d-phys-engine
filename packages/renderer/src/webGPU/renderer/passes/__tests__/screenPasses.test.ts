import { mat4 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { perspectiveProjection } from '../../../../frame/sceneDepth';
import type { CameraData, CameraFocus } from '../../../../frame/types';
import { DEPTH_OF_FIELD_FLOATS, packDepthOfField } from '../depthOfField';
import { packScreenCover, SCREEN_COVER_FLOATS } from '../screenCover';

describe('packScreenCover', () => {
  const out = new Float32Array(SCREEN_COVER_FLOATS);
  const picture = () => [...out.subarray(4)];

  it('lays nothing without a cover, at no fade, or on a screen of the aspect asked for', () => {
    expect(packScreenCover(out, undefined, 1920, 1080)).toBe(false);
    expect(packScreenCover(out, { fade: 0, color: [1, 1, 1] }, 1920, 1080)).toBe(false);
    expect(packScreenCover(out, { fade: 0, color: [0, 0, 0], aspect: 16 / 9 }, 1920, 1080)).toBe(
      false,
    );
  });

  it('bars a wider picture above and below, a narrower one at the sides', () => {
    expect(packScreenCover(out, { fade: 0, color: [0, 0, 0], aspect: 2.4 }, 1920, 1080)).toBe(true);
    expect(picture()).toEqual([0, 140, 1920, 940]);
    expect(packScreenCover(out, { fade: 0, color: [0, 0, 0], aspect: 4 / 3 }, 1920, 1080)).toBe(
      true,
    );
    expect(picture()).toEqual([240, 0, 1680, 1080]);
  });
});

describe('packDepthOfField', () => {
  const out = new Float32Array(DEPTH_OF_FIELD_FLOATS);
  const camera = (focus?: CameraFocus): CameraData =>
    ({
      projectionMatrix: perspectiveProjection(mat4.create(), 0.8, 1.5, 0.1, 1000),
      focus,
    }) as unknown as CameraData;

  it('is off without a focus, and where the widest circle is under a pixel', () => {
    expect(packDepthOfField(out, camera(), 540, 1)).toBe(false);
    expect(packDepthOfField(out, camera({ distance: 2, blur: 0.0008 }), 540, 1)).toBe(false);
  });

  it('takes a depth back to its distance', () => {
    expect(packDepthOfField(out, camera({ distance: 2, blur: 0.02 }), 540, 1)).toBe(true);
    const projection = camera().projectionMatrix;
    const d = 7;
    const depth = (projection[10] * -d + projection[14]) / d;
    expect(out[1] / (depth + out[0])).toBeCloseTo(d, 2);
  });

  it('takes a range’s radius as it is, with no near blur to reach for', () => {
    const far = { start: 5, end: 20, radius: 0.01 };
    expect(packDepthOfField(out, camera({ far }), 500, 1)).toBe(true);
    expect([...out.subarray(2, 4)]).toEqual([0, 0]);
    expect(out[6]).toBe(0);
    expect([...out.subarray(7, 11)]).toEqual([5, 5, 15, 5]);
    expect(packDepthOfField(out, camera({ far: { ...far, radius: 0 } }), 500, 1)).toBe(false);
    packDepthOfField(out, camera({ distance: 2, blur: 0.02 }), 500, 1);
    expect([out[6], out[10]]).toEqual([0, 0]);
  });

  it('blurs towards the camera from a near range’s end, and reaches for the wider of two', () => {
    const near = { start: 4, end: 12, radius: 0.02 };
    const far = { start: 20, end: 50, radius: 0.01 };
    expect(packDepthOfField(out, camera({ near }), 500, 1)).toBe(true);
    expect([...out.subarray(4, 8)]).toEqual([12, 8, 10, 10]);
    expect(out[10]).toBe(0);
    packDepthOfField(out, camera({ near, far }), 500, 1);
    expect([...out.subarray(4, 11)]).toEqual([12, 8, 10, 10, 20, 30, 5]);
    expect(packDepthOfField(out, camera({ near, far: { ...far, radius: 0 } }), 500, 1)).toBe(true);
    expect(packDepthOfField(out, camera({}), 500, 1)).toBe(false);
  });

  it('never reaches further than its taps join up', () => {
    packDepthOfField(out, camera({ distance: 2, blur: Infinity }), 500, 1);
    expect(out[3]).toBe(500);
    expect(out[7]).toBeCloseTo(15, 5);
  });
});
