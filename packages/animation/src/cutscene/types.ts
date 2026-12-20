import type { CameraPose } from '../camera/pose';
import type { SequenceItem } from '../sequence/types';

/**
 * A cutscene: who plays, where, what each does and what the camera, the sound and the screen do
 * over one timeline. Plain data in SI units and the engine's frame, saved as JSON; it names what
 * it plays (clips, camera tracks, sounds) and never holds their data. Where a track is made of
 * cuts of a source, a cut is a `SequenceItem`, so an actor's tracks play as a sequence does.
 *
 * Everything placed is placed in the cutscene's own frame, which `origin` puts in the set.
 */
export interface Cutscene {
  format: typeof CUTSCENE_FORMAT;
  id: string;
  name: string;
  // Seconds; a track that ends sooner holds (a body, a shot) or is silent (the rest)
  duration: number;
  // The stretch it goes round in once there, until it is skipped; absent, it ends at `duration`
  loop?: CutsceneSpan;
  // The scene it plays in, by the asset set's id; absent, or not in the asset set, it plays on
  // whatever stage there is
  set?: string;
  // Which state of the set, where it has several (a room's light sets)
  setVariant?: string;
  origin: CutscenePlace;
  actors: CutsceneActor[];
  // The camera: the cut running has the view, cutting from one to the next or blending over
  // `blendIn`. A gap gives the view back to the viewer's camera
  shots: SequenceItem[];
  // How far its shots see, metres; absent, as far as the viewer's camera does
  farPlane?: number;
  // The lights it brings with it, over what the set and the stage light it with
  lights?: CutsceneLight[];
  sounds: CutsceneSound[];
  lines: CutsceneLine[];
  screen: CutsceneScreenCue[];
}

export const CUTSCENE_FORMAT = 1;

export interface CutscenePlace {
  // Metres
  position: [number, number, number];
  // Degrees about +y
  yaw: number;
}

export interface CutsceneActor {
  // Its name within the cutscene
  id: string;
  // `npc`, a person nobody plays: a humanoid with a face, and no weapons or moves
  kind: 'character' | 'npc' | 'enemy' | 'prop' | 'effect';
  // What plays it, by the asset set's name
  asset: string;
  // Where it stands, unless it is carried; the frame its clips play in
  place: CutscenePlace;
  // Carried on a node of another actor instead, `offset` from it in the node's own frame (a
  // quaternion xyzw); `rotation: false` follows where the node is and not how it is turned
  carriedBy?: {
    actor: string;
    node: string;
    offset?: { position: [number, number, number]; rotation: [number, number, number, number] };
    rotation?: false;
  };
  /**
   * How one body cut follows another: `chained`, each picks up where the one before it left the
   * actor (clips authored on the spot); `staged`, each stands where its clip says, from `place`
   * (clips authored for the set).
   */
  placement: 'chained' | 'staged';
  // When it is seen; absent, throughout. An effect plays from each start, from its own second `in`,
  // at `speed` (1 when absent)
  visible?: (CutsceneSpan & { in?: number; speed?: number })[];
  looks?: CutsceneLook[];
  body: SequenceItem[];
  face: SequenceItem[];
  lip: SequenceItem[];
}

/** What an actor's surface goes through for a while: dissolved, tinted, overlaid. */
export interface CutsceneLook extends CutsceneSpan {
  // What plays it, by the asset set's name
  effect: string;
  // The prop of the actor's it is played on; absent, the body
  on?: string;
}

/** One light of the cutscene's own. */
export interface CutsceneLight {
  // Which light, by the cutscene's source of them; it stands where that says, in the cutscene's
  // own frame
  source: string;
  // When it is on; absent, throughout
  visible?: CutsceneSpan[];
  // Its intensity over time, as a share of its own: evenly sampled from `start`, held outside
  dimmer?: { start: number; sampleRate: number; values: number[] };
  // Where it stands over time instead, of one that moves: metres in the cutscene's own frame, xyz
  // a sample, sampled and held as `dimmer` is
  path?: { start: number; sampleRate: number; positions: number[] };
}

/** A stretch of the timeline, seconds. */
export interface CutsceneSpan {
  start: number;
  duration: number;
}

export interface CutsceneSound extends SequenceItem {
  bus: 'voice' | 'music' | 'effect';
  // Linear; 1 = as recorded
  gain?: number;
  // Seconds, within the cut
  fadeIn?: number;
  fadeOut?: number;
  // Whose voice it is: the actor whose mouth speaks it, unless a lip track does
  actor?: string;
}

export interface CutsceneLine extends CutsceneSpan {
  // The speaker's name and the words, by locale (`zh-CN`)
  speaker?: Record<string, string>;
  text: Record<string, string>;
}

export type CutsceneScreenCue =
  // The picture taken to `color` (display-referred) by a share going `from` → `to`, which then
  // holds until the next fade
  | ({
      kind: 'fade';
      color: [number, number, number];
      from: number;
      to: number;
    } & CutsceneSpan)
  // Bars that leave a picture of `aspect` (width / height)
  | ({ kind: 'letterbox'; aspect: number } & CutsceneSpan);

/** A camera pose with the lens' focus, where the shot sets it. */
export interface CutsceneCameraPose extends CameraPose {
  // Absent: everything is sharp
  focus?: CutsceneFocus;
}

/** What blurs the picture: the lens the shot is taken with, or a range set by hand. */
export type CutsceneFocus<N = number> = CutsceneLensFocus<N> | CutsceneRangeFocus<N>;

export interface CutsceneLensFocus<N = number> {
  // Metres from the camera
  distance: N;
  // The f-number
  aperture: N;
  // Millimetres
  focalLength: N;
}

/**
 * `near` is blurred most up to its start and sharp from its end on; `far` is sharp up to its start
 * and blurred most from its end on. An end left out blurs nothing.
 */
export interface CutsceneRangeFocus<N = number> {
  near?: CutsceneBlurRange<N>;
  far?: CutsceneBlurRange<N>;
  distance?: undefined;
}

export interface CutsceneBlurRange<N = number> {
  // Metres from the camera, the start the nearer of the two
  start: N;
  end: N;
  // The circle of confusion's radius where it is blurred most, as a share of the picture's height
  radius: N;
}
