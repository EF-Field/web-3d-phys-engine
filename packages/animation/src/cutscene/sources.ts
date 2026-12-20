import type { FacialSampler } from '../facial/facial';
import type { CutsceneCameraPose } from './types';

/**
 * What a cutscene's cuts name, loaded: the side that knows the asset set fills it, the side that
 * plays the cutscene only asks. Undefined for a source that is not there, whose cut then plays
 * nothing.
 */
export interface CutsceneSources {
  /** The name of the clip a body source plays as on the actor's model, attached to it. */
  clip(actor: string, source: string): string | undefined;
  /** In the cutscene's frame, metres. */
  camera(source: string): ((time: number, out: CutsceneCameraPose) => void) | undefined;
  /** A face or lip source fitted to the actor's rig. */
  facial(actor: string, source: string): FacialSampler | undefined;
  /** The sound's file. */
  sound(source: string): Promise<ArrayBuffer> | undefined;
}
