import type { BlurRange, CameraData } from '../../../frame/types';

// DepthOfFieldParams (core/depth_of_field_types.wgsl), padded to a multiple of 16 bytes
export const DEPTH_OF_FIELD_FLOATS = 12;

// The widest circle drawn, its radius as a share of the picture's height: the gather's taps
// spread over it, and further apart than this they no longer join up
const WIDEST_RADIUS = 0.03;
// How much wider than a point at infinity a point before the focus may be drawn (at a third of
// the focus distance): nearer it grows without end, and the taps spread with it
const NEAR_REACH = 2;
// Half-resolution pixels: a circle under a pixel across leaves the picture as it is
const VISIBLE_RADIUS = 0.25;
// World units: a range no longer than nothing goes from sharp to blurred at once
const SHORTEST_RANGE = 1e-4;

/**
 * Packs the camera's focus for a picture whose half-resolution targets are `halfHeight` pixels
 * high. False when nothing would be blurred visibly.
 */
export function packDepthOfField(
  out: Float32Array,
  camera: CameraData,
  halfHeight: number,
  exposure: number,
): boolean {
  const { focus, projectionMatrix } = camera;
  if (!focus) return false;
  out.fill(0);
  let reach: number;
  if (focus.distance !== undefined) {
    const radius = (focus.blur / 2) * halfHeight;
    if (!(radius >= VISIBLE_RADIUS) || !(focus.distance > 0)) return false;
    out[2] = focus.distance;
    // A lens focused nearer than its focal length has no finite circle
    out[3] = Math.min(radius, halfHeight);
    reach = radius * NEAR_REACH;
  } else {
    const { near, far } = focus;
    reach = Math.max(near?.radius ?? 0, far?.radius ?? 0) * halfHeight;
    if (!(reach >= VISIBLE_RADIUS)) return false;
    packRange(out, 4, near, near?.end, halfHeight);
    packRange(out, 8, far, far?.start, halfHeight);
  }
  out[0] = projectionMatrix[10];
  out[1] = projectionMatrix[14];
  out[7] = Math.min(reach, WIDEST_RADIUS * halfHeight);
  out[11] = exposure;
  return true;
}

// `sharp` is the end of the range where its blur begins. One left out keeps a length, which the
// shader divides by.
function packRange(
  out: Float32Array,
  offset: number,
  range: BlurRange | undefined,
  sharp: number | undefined,
  halfHeight: number,
): void {
  out[offset] = sharp ?? 0;
  out[offset + 1] = range ? Math.max(range.end - range.start, SHORTEST_RANGE) : SHORTEST_RANGE;
  out[offset + 2] = (range?.radius ?? 0) * halfHeight;
}
