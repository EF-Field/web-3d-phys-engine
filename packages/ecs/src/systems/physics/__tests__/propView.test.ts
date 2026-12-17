import { mat4 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { inView, viewPlanes } from '../props/view';

describe('the view the props are worked out for', () => {
  it('holds what the camera sees with room about it, and nothing behind it', () => {
    const half = Math.PI / 6;
    const projection = mat4.perspective(mat4.create(), 2 * half, 1, 0.1, 100);
    const look = mat4.lookAt(mat4.create(), [0, 2, 0], [0, 2, -1], [0, 1, 0]);
    const planes = viewPlanes(mat4.multiply(mat4.create(), projection, look));
    const edge = 20 * Math.tan(half);
    expect(inView(planes, 0, 2, -20, 0)).toBe(true);
    expect(inView(planes, edge * 0.99, 2, -20, 0)).toBe(true);
    // A little past its side, as it may turn by the time it is drawn
    expect(inView(planes, edge * 1.2, 2, -20, 0)).toBe(true);
    expect(inView(planes, edge * 1.6, 2, -20, 0)).toBe(false);
    expect(inView(planes, 0, 2, 5, 0)).toBe(false);
    expect(inView(planes, 0, 2, 5, 6)).toBe(true);
    expect(inView(planes, 0, 2, -110, 0)).toBe(false);
  });
});
