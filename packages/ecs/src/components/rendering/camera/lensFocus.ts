import type { CutsceneBlurRange, CutsceneFocus } from '@animation/cutscene/types';
import type { BlurRange, CameraFocus } from '@renderer/frame/types';
import { Physics } from '@physics';

const MM = 1e-3;
const DEG = Math.PI / 180;

/**
 * A shot's focus as the camera draws it, seen at `fov` degrees in a world of `unit` world units
 * a metre. A lens' sensor is the one on which its focal length sees that angle.
 */
export function lensFocus(
  focus: CutsceneFocus | undefined,
  fov: number,
  unit: number,
): CameraFocus | undefined {
  if (!focus) return undefined;
  if (focus.distance === undefined) {
    const range = ({ start, end, radius }: CutsceneBlurRange): BlurRange => ({
      start: start * unit,
      end: end * unit,
      radius,
    });
    return {
      ...(focus.near && { near: range(focus.near) }),
      ...(focus.far && { far: range(focus.far) }),
    };
  }
  const focalLength = focus.focalLength * MM;
  return {
    distance: focus.distance * unit,
    blur:
      Physics.Optics.circleAtInfinity(focalLength, focus.aperture, focus.distance) /
      Physics.Optics.sensorHeight(focalLength, fov * DEG),
  };
}
