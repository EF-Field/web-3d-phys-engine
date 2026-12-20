import type { CameraTrack } from '@animation/camera/track';
import { mapFocus } from '@animation/cutscene/focus';
import type { CutsceneFocus } from '@animation/cutscene/types';
import type { HGRPAssetSet } from '../assets/assetSet';

export const HGRP_CAMERA_TRACK_SCHEMA_VERSION = 1;

/**
 * A cooked camera clip (`<actor>/cameras/<clip>.json`, `_cutscenes/<id>/cameras/<clip>.json`), in
 * the frame of the character's root.
 */
export interface HGRPCameraTrack {
  schemaVersion: typeof HGRP_CAMERA_TRACK_SCHEMA_VERSION;
  clip: string;
  sampleRate: number;
  frameCount: number;
  position: number[];
  rotation: number[];
  fov: number[] | null;
  // Each number one for the whole clip, or an array of one per frame
  focus?: CutsceneFocus<number | number[]>;
}

export function hgrpCameraTrack(file: HGRPCameraTrack): CameraTrack {
  const { focus } = file;
  return {
    sampleRate: file.sampleRate,
    frameCount: file.frameCount,
    position: Float32Array.from(file.position),
    rotation: Float32Array.from(file.rotation),
    fov: file.fov ? Float32Array.from(file.fov) : null,
    focus:
      focus &&
      mapFocus(focus, (value) => (typeof value === 'number' ? value : Float32Array.from(value))),
  };
}

export async function readHGRPCameraTrack(
  assets: HGRPAssetSet,
  path: string,
): Promise<CameraTrack> {
  return hgrpCameraTrack(
    await assets.json<HGRPCameraTrack>(
      path,
      HGRP_CAMERA_TRACK_SCHEMA_VERSION,
      'the hgrp-cook step that writes it',
    ),
  );
}
