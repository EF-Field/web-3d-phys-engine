import { mat4 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../../../../types/base';
import { perspectiveProjection } from '../../../../frame/sceneDepth';
import { boxInFrustum, frustumPlanes } from '../frustum';

// A camera at the origin looking down -z, 90° vertical field of view, near 1, far 100
function cameraPlanes(perspective: typeof mat4.perspectiveZO) {
  const projection = perspective(mat4.create(), Math.PI / 2, 1, 1, 100);
  const view = mat4.lookAt(mat4.create(), [0, 0, 0], [0, 0, -1], [0, 1, 0]);
  return frustumPlanes(mat4.multiply(mat4.create(), projection, view));
}

const box = (center: Vec3, half = 0.5): [Vec3, Vec3] => [
  [center[0] - half, center[1] - half, center[2] - half],
  [center[0] + half, center[1] + half, center[2] + half],
];

describe.each([
  ['reversed depth', perspectiveProjection],
  ['forward depth', mat4.perspectiveZO],
])('boxInFrustum (%s)', (_, perspective) => {
  const planes = cameraPlanes(perspective);

  it('keeps a box in front of the camera', () => {
    expect(boxInFrustum(planes, ...box([0, 0, -10]))).toBe(true);
  });

  it('keeps a box straddling a side plane', () => {
    expect(boxInFrustum(planes, ...box([10.4, 0, -10]))).toBe(true);
  });

  it('keeps a box the camera stands inside', () => {
    expect(boxInFrustum(planes, ...box([0, 0, 0], 5))).toBe(true);
  });

  it('drops a box behind the camera', () => {
    expect(boxInFrustum(planes, ...box([0, 0, 10]))).toBe(false);
  });

  it('drops a box beside the view', () => {
    expect(boxInFrustum(planes, ...box([20, 0, -10]))).toBe(false);
    expect(boxInFrustum(planes, ...box([0, -20, -10]))).toBe(false);
  });

  it('drops a box past the far plane', () => {
    expect(boxInFrustum(planes, ...box([0, 0, -200]))).toBe(false);
  });
});
