import type { AnimGraphDef, AnimNodeDef, AnimTransitionDef } from '@animation/graph/graph';
import type { FollowSegment, FollowTrack } from '@ecs/components/rendering/ClipFollowComponent';
import type { WuwaAttachment, WuwaFixedProp, WuwaOwnPlay } from '../formats/preset';
import type { WuwaClipFile } from './clips';

type Carried = WuwaAttachment & Pick<Partial<WuwaFixedProp>, 'plays'>;

/** The bool parameter of a weapon's graph: an attack runs. */
export const WUWA_ATTACKING = 'attacking';

// The states a weapon is in while an attack runs, and once after it, by the two names the game's
// common blueprints give each
const OPEN = ['OpenHold', 'OpenFire'];
const CLOSING = ['Open2Close', 'Close'];

/** Whether an attachment plays clips of its own. */
export function wuwaPlaysClips({ clips, skinned, motion, plays }: Carried): boolean {
  // A skinned one follows its carrier's skeleton
  return (
    clips !== undefined &&
    !skinned &&
    (motion !== undefined || (plays?.some(({ own }) => own !== undefined) ?? false))
  );
}

/**
 * What an attachment plays while its carrier's clip has nothing for it; undefined: its bind pose.
 * `rows` are its own clips/index.json. A weapon is closed whenever no attack runs, in hand as on
 * the back, open while one does (WUWA_ATTACKING) and closes once after it.
 */
export function wuwaRestGraph(
  attachment: WuwaAttachment,
  rows: readonly WuwaClipFile[],
): AnimGraphDef | undefined {
  const { rest, states } = attachment.motion ?? {};
  if (!rest) return undefined;
  const closed = chain('closed', segmentsOf(rest, rows), 'closed');
  const open = chain('open', segmentsOf(stateOf(states, OPEN), rows), 'open');
  const closingSegments = segmentsOf(stateOf(states, CLOSING), rows);
  // A bind pose has no length to play out, so a weapon whose closing is one just closes
  const closes = closingSegments.length > 0 && closingSegments.every(({ clip }) => clip);
  const closing = chain('closing', closes ? closingSegments : [], 'closed');
  const turn = (from: string, to: string, value: boolean): AnimTransitionDef => ({
    from,
    to,
    when: [{ param: WUWA_ATTACKING, op: '==', value }],
    duration: 0,
  });
  const opens = Object.keys(open.states);
  const turns =
    opens.length === 0
      ? []
      : [
          ...Object.keys({ ...closed.states, ...closing.states }).map((from) =>
            turn(from, 'open', true),
          ),
          ...opens.map((from) => turn(from, closes ? 'closing' : 'closed', false)),
        ];
  return {
    name: attachment.id,
    params: { [WUWA_ATTACKING]: { type: 'bool', default: false } },
    root: {
      kind: 'stateMachine',
      entry: 'closed',
      states: { ...closed.states, ...open.states, ...closing.states },
      transitions: [...turns, ...closed.transitions, ...open.transitions, ...closing.transitions],
    },
  };
}

/** What an attachment plays along with each of its carrier's clips, by the clip's name. */
export function wuwaFollowTracks(
  { motion, plays }: Carried,
  rows: readonly WuwaClipFile[],
): Map<string, FollowTrack> {
  const tracks = new Map<string, FollowTrack>();
  for (const [clip, play] of Object.entries(motion?.byBodyAnim ?? {})) {
    tracks.set(clip, { segments: segmentsOf(play, rows) });
  }
  for (const { clip, start, own } of plays ?? []) {
    if (own) tracks.set(clip, { from: start, segments: segmentsOf(own, rows) });
  }
  return tracks;
}

/** The carrier's clips a weapon opens for: its attacks and skills. */
export function wuwaAttackClips(rows: readonly WuwaClipFile[]): Set<string> {
  return new Set(rows.flatMap(({ name, browse }) => (browse?.category === 'battle' ? [name] : [])));
}

/** The rows of the clips a graph and tracks play. */
export function wuwaPlayedRows(
  rows: readonly WuwaClipFile[],
  graph: AnimGraphDef | undefined,
  tracks: ReadonlyMap<string, FollowTrack>,
): WuwaClipFile[] {
  const names = new Set<string | undefined>(
    [...tracks.values()].flatMap(({ segments }) => segments.map(({ clip }) => clip)),
  );
  if (graph?.root.kind === 'stateMachine') {
    for (const state of Object.values(graph.root.states)) {
      if (state.kind === 'clip') names.add(state.clip);
    }
  }
  return rows.filter(({ name }) => names.has(name));
}

function stateOf(
  states: Readonly<Record<string, WuwaOwnPlay>> | undefined,
  names: readonly string[],
): WuwaOwnPlay | undefined {
  return names.map((name) => states?.[name]).find((play) => play !== undefined);
}

// A play's segments with what the cook left at its default written out
function segmentsOf(play: WuwaOwnPlay | undefined, rows: readonly WuwaClipFile[]): FollowSegment[] {
  return (play?.segments ?? []).map((segment) => {
    const { clip, start = 0, clipStart = 0, rate = 1, loops = 1 } = segment;
    if (clip === null) {
      return { start, clipStart, clipEnd: segment.clipEnd ?? clipStart, rate, loops };
    }
    const row = rows.find(({ name }) => name === clip);
    if (!row) throw new Error(`[wuwa] no clip "${clip}" in the attachment's index`);
    const clipEnd = segment.clipEnd ?? row.duration ?? clipStart;
    return { clip, start, clipStart, clipEnd, rate, loops };
  });
}

// One state per segment, each handing on to the next once it has played its loops
function chain(
  prefix: string,
  segments: readonly FollowSegment[],
  next: string,
): { states: Record<string, AnimNodeDef>; transitions: AnimTransitionDef[] } {
  const states: Record<string, AnimNodeDef> = {};
  const transitions: AnimTransitionDef[] = [];
  const stateName = (i: number) => (i === 0 ? prefix : `${prefix}_${i}`);
  segments.forEach(({ clip, rate, loops }, i) => {
    const from = stateName(i);
    const to = i + 1 < segments.length ? stateName(i + 1) : next;
    states[from] = clip ? { kind: 'clip', clip, speed: rate, loop: true } : { kind: 'empty' };
    // A state back to itself is its clip looping; a bind pose has no length to wait out
    if (clip && to !== from) transitions.push({ from, to, exitTime: loops, duration: 0 });
  });
  return { states, transitions };
}
