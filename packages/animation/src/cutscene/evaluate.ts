import { fadeIn, type SequenceShare } from '../sequence/evaluate';
import { itemLength, type SequenceItem } from '../sequence/types';
import type { Cutscene, CutsceneLight, CutsceneLine, CutsceneSpan } from './types';

// What a cutscene's plain tracks say at a time. Each is a function of the time alone, like a
// sequence's pose: a seek, a pause and a frame rendered offline all read the same.

export function runsAt(span: CutsceneSpan, t: number): boolean {
  return span.start <= t && t < span.start + span.duration;
}

/** Whether the actor is seen at `t`. */
export function seenAt(visible: readonly CutsceneSpan[] | undefined, t: number): boolean {
  return visible === undefined || visible.some((span) => runsAt(span, t));
}

/** The share of its intensity the light shines with at `t`; 0, it is off. */
export function lightShareAt({ visible, dimmer }: CutsceneLight, t: number): number {
  if (!seenAt(visible, t)) return 0;
  if (!dimmer) return 1;
  return sampledAt(dimmer, dimmer.values, 1, 0, t);
}

/** Where a light that moves stands at `t`, metres in the cutscene's own frame. */
export function lightPositionAt(
  path: NonNullable<CutsceneLight['path']>,
  t: number,
): [number, number, number] {
  const at = (axis: number) => sampledAt(path, path.positions, 3, axis, t);
  return [at(0), at(1), at(2)];
}

// One component of evenly sampled values, `size` a sample, held outside them
function sampledAt(
  { start, sampleRate }: { start: number; sampleRate: number },
  values: readonly number[],
  size: number,
  component: number,
  t: number,
): number {
  const last = values.length / size - 1;
  const at = Math.min(Math.max((t - start) * sampleRate, 0), last);
  const k = Math.floor(at);
  const from = values[k * size + component];
  const to = values[Math.min(k + 1, last) * size + component];
  return from + (to - from) * (at - k);
}

/**
 * A track's items as a timeline plays them that has gone round its loop `rounds` times, by the time
 * run since its start, which the loop does not set back: what starts in the loop starts again each
 * round, what started before it plays out once, and what comes after is not reached. Those over by
 * `since` are left out.
 */
export function itemsGoingRound<T extends SequenceItem>(
  items: readonly T[],
  loop: CutsceneSpan,
  rounds: number,
  since: number,
): T[] {
  const out: T[] = [];
  for (const item of items) {
    if (item.start >= loop.start + loop.duration) continue;
    const last = item.start < loop.start ? 0 : rounds;
    for (let round = 0; round <= last; round++) {
      const start = item.start + round * loop.duration;
      if (start + itemLength(item) > since) out.push(round === 0 ? item : { ...item, start });
    }
  }
  return out;
}

/** The line spoken at `t`: the latest to have started. */
export function lineAt(lines: readonly CutsceneLine[], t: number): CutsceneLine | undefined {
  let found: CutsceneLine | undefined;
  for (const line of lines) {
    if (runsAt(line, t) && (!found || line.start >= found.start)) found = line;
  }
  return found;
}

export interface CutsceneScreen {
  // The share of `color` over the picture, 0..1
  fade: number;
  color: [number, number, number];
  // The aspect the picture is cut to; undefined, the whole screen
  aspect: number | undefined;
}

/** The fade and the bars at `t`. */
export function screenAt(cues: Cutscene['screen'], t: number): CutsceneScreen {
  const out: CutsceneScreen = { fade: 0, color: [0, 0, 0], aspect: undefined };
  let latest = -Infinity;
  for (const cue of cues) {
    if (cue.kind === 'letterbox') {
      if (runsAt(cue, t)) out.aspect = cue.aspect;
    } else if (cue.start <= t && cue.start >= latest) {
      latest = cue.start;
      const x = cue.duration > 0 ? Math.min((t - cue.start) / cue.duration, 1) : 1;
      out.fade = cue.from + (cue.to - cue.from) * x;
      out.color = cue.color;
    }
  }
  return out;
}

// Shots this close follow one another: the seconds are sums of cut lengths
const CONTIGUOUS = 1e-3;

const endOf = (shot: SequenceItem) => shot.start + itemLength(shot);

// The latest of the first `count` shots that still runs at `t`, or ended within `slack` of it
function runningBefore(
  sorted: readonly SequenceItem[],
  count: number,
  t: number,
  slack: number,
): SequenceItem | undefined {
  for (let k = count - 1; k >= 0; k--) {
    if (sorted[k].start <= t && t < endOf(sorted[k]) + slack) return sorted[k];
  }
  return undefined;
}

// The shot that has the view at `t`: the latest running, or past the last, the one that ended last
function shotAt(sorted: readonly SequenceItem[], t: number): SequenceItem | undefined {
  const running = runningBefore(sorted, sorted.length, t, 0);
  if (running || sorted.length === 0 || sorted[sorted.length - 1].start > t) return running;
  return sorted.reduce((last, shot) => (endOf(shot) > endOf(last) ? shot : last));
}

/**
 * The shots that share the view at `t`, the latest first: each has its fade-in's part of what the
 * ones after it leave, over the shot that had the view when it started, which plays on. What the
 * shares leave of 1 is the viewer's camera: a gap, or a shot fading in out of one. The last shot
 * holds its end. `sorted` is by start.
 */
export function shotSharesAt(
  sorted: readonly SequenceItem[],
  t: number,
  out: SequenceShare[],
): void {
  out.length = 0;
  let remaining = 1;
  let shot = shotAt(sorted, t);
  while (shot && remaining > 0) {
    const weight = remaining * fadeIn(shot, t);
    if (weight > 0) out.push({ item: shot, weight });
    remaining -= weight;
    shot = runningBefore(sorted, sorted.indexOf(shot), shot.start, CONTIGUOUS);
  }
}
