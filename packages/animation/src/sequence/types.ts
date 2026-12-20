/**
 * A timeline: tracks of items, each item a cut of a source (a motion, a sound) placed at a
 * time. Plain data, saved as JSON; it names its sources and never holds their data.
 */
export interface Sequence {
  name: string;
  tracks: SequenceTrack[];
  sources: SequenceSource[];
}

export type SequenceTrackKind = 'body' | 'face' | 'lip' | 'camera' | 'audio';

export interface SequenceTrack {
  kind: SequenceTrackKind;
  name: string;
  items: SequenceItem[];
}

export interface SequenceItem {
  // SequenceSource.id
  source: string;
  // Where it starts on the timeline, seconds
  start: number;
  // The cut of the source it plays, source seconds
  in: number;
  out: number;
  speed?: number;
  // Plays the cut over again until the next item takes over (body)
  loop?: boolean;
  // Seconds it takes to fade in over what played before it, which plays on meanwhile (body)
  blendIn?: number;
}

/** A source an item plays: one part of a file, known by the file's content hash. */
export interface SequenceSource {
  // `<content hash>#<part>`
  id: string;
  // The file's name, to ask for it again by
  file: string;
  part: SequenceTrackKind;
  duration: number;
  // How a motion is fitted to a character as it is baked (MmdBakeOptions)
  fit?: { softIk: number; smoothing: number };
}

export const SEQUENCE_FORMAT = 1;

export const TRACK_KINDS: readonly SequenceTrackKind[] = ['body', 'face', 'lip', 'camera', 'audio'];

export function emptySequence(name = 'untitled'): Sequence {
  return {
    name,
    tracks: TRACK_KINDS.map((kind) => ({ kind, name: kind, items: [] })),
    sources: [],
  };
}

const NO_ITEMS: SequenceItem[] = [];

/** The items of a sequence's track of `kind` (its first). */
export function trackItems(sequence: Sequence, kind: SequenceTrackKind): SequenceItem[] {
  return sequence.tracks.find((track) => track.kind === kind)?.items ?? NO_ITEMS;
}

/** An item's length on the timeline (one pass of its cut). */
export function itemLength(item: SequenceItem): number {
  return (item.out - item.in) / (item.speed ?? 1);
}

/** Where the last item's single pass ends. */
export function sequenceDuration(sequence: Sequence): number {
  let end = 0;
  for (const track of sequence.tracks) {
    for (const item of track.items) end = Math.max(end, item.start + itemLength(item));
  }
  return end;
}

/** The JSON a sequence is saved as. */
export function writeSequence(sequence: Sequence): string {
  return JSON.stringify({ format: SEQUENCE_FORMAT, ...sequence }, null, 2);
}

/** Reads a saved sequence; throws on anything that is not one. */
export function readSequence(json: string): Sequence {
  const data = JSON.parse(json) as Partial<Sequence> & { format?: number };
  if (
    data.format !== SEQUENCE_FORMAT ||
    !Array.isArray(data.tracks) ||
    !Array.isArray(data.sources)
  ) {
    throw new Error('not a sequence file');
  }
  // Every kind of track is there to edit, whether the file has items on it or not
  const tracks = TRACK_KINDS.map(
    (kind) => data.tracks!.find((track) => track.kind === kind) ?? { kind, name: kind, items: [] },
  );
  return { name: String(data.name ?? 'untitled'), tracks, sources: data.sources };
}

/** A sound an audio item plays from a timeline time on (`audioCues`). */
export interface AudioCue {
  source: string;
  // Timeline seconds from then until it starts
  delay: number;
  // Where in the source it starts, and how much of it plays, source seconds
  offset: number;
  duration: number;
  speed: number;
}

/** An item's sound when the timeline is at `from`; undefined once its cut is over. */
export function soundCue(item: SequenceItem, from: number): AudioCue | undefined {
  const speed = item.speed ?? 1;
  const offset = item.in + Math.max(0, from - item.start) * speed;
  if (offset >= item.out) return undefined;
  return {
    source: item.source,
    delay: Math.max(0, item.start - from),
    offset,
    duration: item.out - offset,
    speed,
  };
}

/** The sounds of the audio track still to play, or playing, when the timeline is at `from`. */
export function audioCues(sequence: Sequence, from: number): AudioCue[] {
  return trackItems(sequence, 'audio').flatMap((item) => soundCue(item, from) ?? []);
}

/**
 * The item of a `kind` track whose cut is running at `t`: the latest to have started, until its
 * cut ends. Undefined in a gap, where what the track drives is left to the character (the
 * viewer's camera, the resting face).
 */
export function runningItemAt(
  sequence: Sequence,
  kind: SequenceTrackKind,
  t: number,
): SequenceItem | undefined {
  return runningItem(trackItems(sequence, kind), t);
}

/** The one of `items` whose cut is running at `t`, as `runningItemAt` has it. */
export function runningItem(items: readonly SequenceItem[], t: number): SequenceItem | undefined {
  let found: SequenceItem | undefined;
  for (const item of items) {
    const running = item.start <= t && t < item.start + itemLength(item);
    if (running && (!found || item.start >= found.start)) found = item;
  }
  return found;
}
