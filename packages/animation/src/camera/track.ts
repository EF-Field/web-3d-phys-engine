import { quat } from 'gl-matrix';
import { mapFocus } from '../cutscene/focus';
import type { CutsceneCameraPose, CutsceneFocus } from '../cutscene/types';

/**
 * A baked camera clip: the camera's pose per frame, in the frame it was authored in. The camera
 * looks along its local +Z with +Y up.
 */
export interface CameraTrack {
  sampleRate: number;
  frameCount: number;
  // xyz per frame
  position: Float32Array;
  // Quaternion xyzw per frame
  rotation: Float32Array;
  // Vertical field of view in degrees per frame; null where the clip leaves the lens alone
  fov: Float32Array | null;
  // Each number per frame, or one for all of them; absent where the clip sets none
  focus?: CutsceneFocus<number | Float32Array>;
}

const a = quat.create();
const b = quat.create();

/**
 * The track's pose at `time`, between its frames, and its focus if it sets one; fov 0 where the
 * clip has no lens curve.
 */
export function sampleCameraTrack(track: CameraTrack, time: number, out: CutsceneCameraPose): void {
  const last = track.frameCount - 1;
  const f = Math.min(Math.max(time * track.sampleRate, 0), last);
  const i = Math.floor(f);
  const j = Math.min(i + 1, last);
  const t = f - i;
  const { position: p, rotation: r, fov } = track;
  for (let k = 0; k < 3; k++) {
    out.position[k] = p[i * 3 + k] + (p[j * 3 + k] - p[i * 3 + k]) * t;
  }
  quat.set(a, r[i * 4], r[i * 4 + 1], r[i * 4 + 2], r[i * 4 + 3]);
  quat.set(b, r[j * 4], r[j * 4 + 1], r[j * 4 + 2], r[j * 4 + 3]);
  quat.slerp(out.rotation, a, b, t);
  const at = (values: Float32Array) => values[i] + (values[j] - values[i]) * t;
  out.fov = fov ? at(fov) : 0;
  out.focus =
    track.focus &&
    mapFocus(track.focus, (value) => (typeof value === 'number' ? value : at(value)));
}
