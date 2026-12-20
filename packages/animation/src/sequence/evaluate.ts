import { quat, vec3 } from 'gl-matrix';
import { sampleCarriedFrame, sampleClipStance } from '../locomotion/rootMotion';
import type {
  AnimClipSource,
  AnimContribution,
  AnimLayerSample,
  AnimOverlaySample,
  AnimPlayback,
  ClipStance,
} from '../graph/program';
import type { AnimPoseSource } from '../graph/source';
import type { CameraPose, CameraSampler } from '../camera/pose';
import type { AnimationClip } from '../clip/types';
import type { FacialRig, FacialSampler } from '../facial/facial';
import { createFacialLips, type FacialLips, layFacialLips } from '../facial/lips';
import {
  runningItem,
  runningItemAt,
  sequenceDuration,
  trackItems,
  type Sequence,
  type SequenceItem,
} from './types';

const NO_OVERLAYS: AnimOverlaySample[] = [];
const NO_LAYERS: AnimLayerSample[] = [];
// A share below this is dropped: what faded out has no measurable part in the pose
const NEGLIGIBLE = 1e-4;

/** Where an item's cut is at timeline time `t`: held at its ends, or wrapped where it loops. */
export function itemTimeAt(item: SequenceItem, t: number): number {
  const length = item.out - item.in;
  const played = Math.max(0, t - item.start) * (item.speed ?? 1);
  if (item.loop && length > 0) return item.in + (played % length);
  return item.in + Math.min(played, length);
}

/** The share of an item that has faded in over what played before it. */
export function fadeIn(item: SequenceItem, t: number): number {
  const blend = item.blendIn ?? 0;
  if (!(blend > 0)) return t >= item.start ? 1 : 0;
  const x = Math.min(Math.max((t - item.start) / blend, 0), 1);
  return x * x * (3 - 2 * x);
}

/** One weighted item of a track at a time. */
export interface SequenceShare {
  item: SequenceItem;
  weight: number;
}

/**
 * A track's items at timeline time `t`: the latest item that has
 * started takes its fade-in share, and what remains goes to the one before it, and so on — so
 * an item fades in over whatever played before it while that plays on, and a gap holds the item
 * before it at its last frame. Before the first item starts, the first item holds its in point.
 * `sorted` is the track's items by start.
 */
export function sharesAt(sorted: readonly SequenceItem[], t: number, out: SequenceShare[]): void {
  out.length = 0;
  let latest = -1;
  while (latest + 1 < sorted.length && sorted[latest + 1].start <= t) latest++;
  if (latest < 0) {
    if (sorted.length > 0) out.push({ item: sorted[0], weight: 1 });
    return;
  }
  let remaining = 1;
  for (let k = latest; k >= 0 && remaining > NEGLIGIBLE; k--) {
    const share = k === 0 ? 1 : fadeIn(sorted[k], t);
    const weight = remaining * share;
    if (weight > NEGLIGIBLE) out.push({ item: sorted[k], weight });
    remaining -= weight;
  }
}

/** Writes where a clip stands the character at a time of its own, in the model's space. */
export type StanceSampler = (clip: AnimationClip, time: number, out: ClipStance) => void;

const carriedStance: StanceSampler = (clip, time, out) =>
  sampleCarriedFrame(clip.frame, time, out.translation, out.rotation);

const createStance = (): ClipStance => ({ translation: vec3.create(), rotation: quat.create() });
const at = createStance();
const turned = vec3.create();

// out ← a · b
function compose(out: ClipStance, a: ClipStance, b: ClipStance): void {
  vec3.transformQuat(turned, b.translation, a.rotation);
  vec3.add(out.translation, a.translation, turned);
  quat.multiply(out.rotation, a.rotation, b.rotation);
  quat.normalize(out.rotation, out.rotation);
}

/**
 * The transform each item's stances (`stanceOf`) are composed onto, items by start: the first's in
 * point stands at the entity's home, and every later item's in point where the item before it
 * stands when it starts. So a cut picks up where the timeline left the character instead of
 * jumping to wherever its source stood at that moment. `complete` is false while a clip is
 * not attached (it counts as standing still).
 */
export function sequenceOrigins(
  sorted: readonly SequenceItem[],
  clipOf: (item: SequenceItem) => AnimationClip | undefined,
  stanceOf: StanceSampler = carriedStance,
): { origins: ClipStance[]; complete: boolean } {
  const origins: ClipStance[] = [];
  let complete = true;
  sorted.forEach((item, k) => {
    const clip = clipOf(item);
    if (!clip) complete = false;
    const origin = createStance();
    if (k > 0) {
      const previous = sorted[k - 1];
      const before = clipOf(previous);
      vec3.copy(origin.translation, origins[k - 1].translation);
      quat.copy(origin.rotation, origins[k - 1].rotation);
      if (before) {
        stanceOf(before, itemTimeAt(previous, item.start), at);
        compose(origin, origin, at);
      }
    }
    if (clip) {
      stanceOf(clip, item.in, at);
      quat.invert(at.rotation, at.rotation);
      vec3.transformQuat(at.translation, at.translation, at.rotation);
      vec3.negate(at.translation, at.translation);
      compose(origin, origin, at);
    }
    origins.push(origin);
  });
  return { origins, complete };
}

export interface SequenceRunOptions {
  /**
   * How one body item follows another: `chained`, each picks up where the one before it left the
   * character; `staged`, each stands where its clip says, from the entity's home.
   */
  placement?: 'chained' | 'staged';
  // Root motion carries the character as a clip's frame does, a humanoid clip's in units of this
  // (the Avatar's human scale). Absent, only a frame carries it
  humanScale?: number;
  // The timeline's length where it is not its own items' (a track of a longer timeline)
  duration?: number;
}

/** What a timeline does with the face now. */
export interface SequenceFace {
  pausesBlink: boolean;
  // Set where the lips play without a face track: the rest of the face is the body clip's
  lips: FacialLips | undefined;
}

interface FacialCut {
  sampler: FacialSampler;
  time: number;
}

function clearRegions(rig: FacialRig, { regions }: FacialSampler, out: Float32Array): void {
  for (let c = 0; c < out.length; c++) if (regions.has(rig.ctrlRegion[c])) out[c] = 0;
}

/**
 * A sequence played on one character: the timeline's clock, and the pose its body track gives
 * at that time. The pose is a function of the time alone, so a seek needs nothing but the new
 * time, and a frame rendered offline is the frame played.
 *
 * `clipOf` names the clip a source plays as on this character (its bake). An edit replaces
 * `sequence` rather than changing it in place.
 */
export class SequenceRun implements AnimPoseSource {
  time = 0;
  // Wraps to the start at the end; otherwise holds there
  loop = true;
  // A clock the timeline follows while it gives a time (the music's), in place of `advance`'s
  clock: (() => number | undefined) | undefined;
  // The camera animation a camera source plays (in the frame the motions are placed in)
  cameraOf: ((source: string) => CameraSampler | undefined) | undefined;
  // The ctrl weights a face or lip source plays, on the character's rig
  facialOf: ((source: string) => FacialSampler | undefined) | undefined;
  // The lip items in place of the track's, where the timeline went back but the voices did not
  lipItems: readonly SequenceItem[] | undefined;
  private readonly faceCut = {} as FacialCut;
  private readonly lipCut = {} as FacialCut;
  private readonly lips = createFacialLips();
  private readonly faceNow: SequenceFace = { pausesBlink: false, lips: undefined };
  private from = 0;
  private cut: number | undefined;
  private sorted: SequenceItem[] = [];
  private sortedOf: Sequence | undefined;
  private origins: Map<SequenceItem, ClipStance> | undefined;
  private originsNow: Map<SequenceItem, ClipStance> | undefined;
  private readonly stanceOf: StanceSampler;
  private readonly shares: SequenceShare[] = [];
  private readonly output: AnimContribution[] = [];
  private readonly pool: (AnimContribution & { stance: ClipStance })[] = [];
  private readonly playback: AnimPlayback = {
    clip: undefined as never,
    time: 0,
    elapsed: 0,
    loop: false,
    speed: 1,
    state: undefined,
  };

  constructor(
    public sequence: Sequence,
    private readonly clipOf: (source: string) => string,
    private readonly options: SequenceRunOptions = {},
  ) {
    const { humanScale } = options;
    this.stanceOf =
      humanScale === undefined
        ? carriedStance
        : (clip, time, out) => sampleClipStance(clip, time, humanScale, out);
  }

  get duration(): number {
    return this.options.duration ?? sequenceDuration(this.sequence);
  }

  seek(seconds: number): void {
    this.time = this.from = Math.min(Math.max(seconds, 0), this.duration);
    // A jump nothing should decay across: any running inertialization ends
    this.cut = 0;
  }

  advance(delta: number): void {
    const external = this.clock?.();
    if (external !== undefined) {
      this.from = this.time;
      this.time = external;
      if (this.time < this.from) this.seek(external);
      return;
    }
    const duration = this.duration;
    this.from = this.time;
    let time = this.time + delta;
    if (time > duration) time = this.loop && duration > 0 ? time % duration : duration;
    // A wrap is a cut back to the start, like a seek
    if (time < this.from) this.seek(time);
    else this.time = time;
  }

  evaluate(clips: AnimClipSource): readonly AnimContribution[] {
    this.output.length = 0;
    if (this.sortedOf !== this.sequence) {
      this.sorted = [...trackItems(this.sequence, 'body')].sort((a, b) => a.start - b.start);
      this.sortedOf = this.sequence;
      this.origins = undefined;
    }
    if (!this.origins && this.options.placement !== 'staged') {
      const { origins, complete } = sequenceOrigins(
        this.sorted,
        (item) => clips(this.clipOf(item.source)),
        this.stanceOf,
      );
      const byItem = new Map(this.sorted.map((item, k) => [item, origins[k]]));
      // A clip attached later moves the origins after it: worked out again next frame
      if (complete) this.origins = byItem;
      this.originsNow = byItem;
    }
    sharesAt(this.sorted, this.time, this.shares);
    let total = 0;
    for (const { item, weight } of this.shares) {
      const clip = clips(this.clipOf(item.source));
      if (!clip) continue;
      const contribution = (this.pool[this.output.length] ??= {
        clip,
        time: 0,
        previous: 0,
        weight: 0,
        overlays: NO_OVERLAYS,
        state: undefined,
        elapsed: 0,
        stance: createStance(),
      });
      contribution.clip = clip;
      contribution.time = itemTimeAt(item, this.time);
      contribution.previous = itemTimeAt(item, this.from);
      contribution.weight = weight;
      contribution.elapsed = Math.max(0, this.time - item.start);
      this.stanceOf(clip, contribution.time, contribution.stance);
      const origin = this.originsNow?.get(item);
      if (origin) compose(contribution.stance, origin, contribution.stance);
      this.output.push(contribution);
      total += weight;
    }
    // A source not baked yet leaves its share to the rest
    if (total > 0 && total < 1) for (const c of this.output) c.weight /= total;
    return this.output;
  }

  layers(): readonly AnimLayerSample[] {
    return NO_LAYERS;
  }

  current(): AnimPlayback | undefined {
    let heaviest: AnimContribution | undefined;
    for (const c of this.output) if (!heaviest || c.weight > heaviest.weight) heaviest = c;
    if (!heaviest) return undefined;
    const playback = this.playback;
    playback.clip = heaviest.clip;
    playback.time = heaviest.time;
    playback.elapsed = heaviest.elapsed;
    return playback;
  }

  /** The camera track's pose now into `out`; false where no camera item has the view. */
  camera(out: CameraPose): boolean {
    const item = runningItemAt(this.sequence, 'camera', this.time);
    const sampler = item && this.cameraOf?.(item.source);
    if (!item || !sampler) return false;
    sampler(itemTimeAt(item, this.time), out);
    return true;
  }

  /**
   * Lays the face and lip tracks over the ctrl weights in `out`, the face the body clip gives. A
   * face track takes the whole face: the regions neither track keys fall back to the resting
   * `pose`, and the two tracks add. Lips alone take only the mouth. Undefined where neither has a
   * running item, `out` untouched.
   */
  facial(rig: FacialRig, pose: Float32Array, out: Float32Array): SequenceFace | undefined {
    const face = this.facialCut('face', this.faceCut);
    const lip = this.facialCut('lip', this.lipCut);
    if (!face && !lip) return undefined;
    const result = this.faceNow;
    result.pausesBlink = Boolean(face?.sampler.pausesBlink || lip?.sampler.pausesBlink);
    result.lips = undefined;
    if (face) out.set(pose);
    else if (lip) result.lips = layFacialLips(rig, lip.sampler, lip.time, this.lips);
    for (const cut of [face, lip]) if (cut) clearRegions(rig, cut.sampler, out);
    face?.sampler.add(face.time, out);
    lip?.sampler.add(lip.time, out);
    return result;
  }

  private facialCut(kind: 'face' | 'lip', cut: FacialCut): FacialCut | undefined {
    const items = (kind === 'lip' && this.lipItems) || trackItems(this.sequence, kind);
    const item = runningItem(items, this.time);
    const sampler = item && this.facialOf?.(item.source);
    if (!item || !sampler) return undefined;
    cut.sampler = sampler;
    cut.time = itemTimeAt(item, this.time);
    return cut;
  }

  takeInertialization(): number | undefined {
    const cut = this.cut;
    this.cut = undefined;
    return cut;
  }
}
