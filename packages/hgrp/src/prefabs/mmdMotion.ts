import { findVmdDiscontinuities, type VmdDiscontinuity } from '@animation/mmd/filter';
import type { CameraSampler } from '@animation/camera/pose';
import { mmdCameraSampler } from '@animation/mmd/camera';
import { bakeMmdClip, MmdRetarget, unplayedMmdBones } from '@animation/mmd/retarget';
import { readVmd, VMD_FRAME_RATE } from '@animation/mmd/vmd';
import { hgrpMmdTarget } from '../readers/mmdTarget';
import { hgrpCharacterModel, type HGRPCharacter } from './character';

export interface HGRPMmdMotion {
  clip: string;
  duration: number;
  frames: number;
  // The motion's moving bones the semi-standard skeleton lacks: model-specific, not played
  unplayed: string[];
  // Frames at which the motion data itself jumps (cuts, glitches)
  jumps: VmdDiscontinuity[];
  settings: HGRPMmdBakeSettings;
  bakeMs: number;
}

/** How a motion is fitted to the character as it is baked (see `MmdBakeOptions`). */
export interface HGRPMmdBakeSettings {
  softIk: number;
  smoothing: number;
}

export const HGRP_MMD_BAKE_DEFAULTS: HGRPMmdBakeSettings = { softIk: 0.02, smoothing: 1 };

/**
 * The clip a motion bakes to on a character, by the motion's id (its file's content hash) and
 * the fit: a motion baked once with a fit is attached once, and played again by this name.
 */
export function hgrpMmdClipName(motion: string, settings: HGRPMmdBakeSettings): string {
  return `mmd/${motion}/${settings.softIk}/${settings.smoothing}`;
}

/**
 * Bakes a VMD file's motion onto the character and attaches it as one of the model's clips,
 * ready to play by the returned name; a motion already baked with the same fit is not baked
 * again (`bakeMs` 0). `id` identifies the motion (its file's content hash). Throws when the
 * character is not loaded or its skeleton is not one a motion can drive.
 */
export async function attachHGRPMmdMotion(
  character: HGRPCharacter,
  vmd: ArrayBuffer,
  id: string,
  settings: HGRPMmdBakeSettings = HGRP_MMD_BAKE_DEFAULTS,
): Promise<HGRPMmdMotion> {
  const motion = await readVmd(vmd);
  const model = hgrpCharacterModel(character);
  if (!model) throw new Error(`${character.assetId}: not loaded`);
  const target = hgrpMmdTarget(model);
  if (!target) throw new Error(`${character.assetId}: no humanoid skeleton to drive`);
  const name = hgrpMmdClipName(id, settings);
  const animations = (model.animations ??= []);
  const started = performance.now();
  let clip = animations.find((candidate) => candidate.name === name);
  if (!clip) {
    clip = bakeMmdClip(target, motion, { name, ...settings });
    animations.push(clip);
  }
  const bakeMs = performance.now() - started;
  return {
    clip: clip.name,
    duration: clip.duration,
    frames: motion.frameCount,
    unplayed: unplayedMmdBones(motion),
    jumps: findVmdDiscontinuities(motion),
    settings,
    bakeMs,
  };
}

/**
 * A VMD file's camera, scaled to the character as its motions are: the stage the camera was
 * authored on is the one the character's motion stands on. Undefined for a file without camera
 * keys; throws as `attachHGRPMmdMotion` does.
 */
export async function hgrpMmdCamera(
  character: HGRPCharacter,
  vmd: ArrayBuffer,
): Promise<{ sample: CameraSampler; duration: number } | undefined> {
  const track = (await readVmd(vmd)).camera;
  const model = hgrpCharacterModel(character);
  if (!model) throw new Error(`${character.assetId}: not loaded`);
  const target = hgrpMmdTarget(model);
  if (!target) throw new Error(`${character.assetId}: no humanoid skeleton to scale to`);
  if (!track) return undefined;
  return {
    sample: mmdCameraSampler(track, new MmdRetarget(target).proxy.unit),
    duration: track.frames[track.frames.length - 1] / VMD_FRAME_RATE,
  };
}
