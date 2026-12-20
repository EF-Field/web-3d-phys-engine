/**
 * Sound events: what a name means to the ear. An event plays a tree of sounds, stops what others
 * play, or sets a switch later ones choose by. Gains are linear, times seconds, pitches cents,
 * filters Hz.
 */

type Placed = {
  // Its share among the items of a random pick (50 if not given)
  weight?: number;
  // Waited before it starts, and a random wait in a range on top
  delay?: number;
  delayRange?: readonly [number, number];
};

export type SoundNode =
  | ({
      kind: 'sound';
      file: string;
      // How long the file is
      seconds: number;
      gain?: number;
      // dB, drawn anew each time and added
      gainRange?: readonly [number, number];
      cents?: number;
      centsRange?: readonly [number, number];
      lowPass?: number;
      highPass?: number;
      // Times it plays, 0 without end, over again between the points of `loop` (all of it without)
      rounds?: number;
      loop?: readonly [number, number];
    } & Placed)
  // All of them at once
  | ({ kind: 'layer'; items: readonly SoundNode[] } & Placed)
  | ({
      // One of them each time: drawn by weight (`random`), each once before any comes again
      // (`shuffle`) or in order. The last `avoid` played are not drawn again. With `rounds`, all of
      // them, one after the other, that many times over
      kind: 'pick';
      order: 'random' | 'shuffle' | 'sequence';
      avoid?: number;
      rounds?: number;
      items: readonly SoundNode[];
    } & Placed)
  | ({
      // What the switch `group` of whoever sounds is set to, or `start` before it is set
      kind: 'switch';
      group: string;
      start: string;
      cases: readonly { value: string; default: boolean; items: readonly SoundNode[] }[];
    } & Placed);

export type SoundEventAction =
  | { kind: 'play'; play: SoundNode; delay?: number; fade?: number }
  // Posts other events
  | { kind: 'post'; events: readonly string[]; delay?: number }
  // Stops what `events` play on whoever sounds, or `everywhere`
  | {
      kind: 'stop';
      events: readonly string[];
      everywhere?: boolean;
      delay?: number;
      fade?: number;
    }
  | { kind: 'set'; group: string; value: string };

export type SoundEvents = Readonly<Record<string, readonly SoundEventAction[]>>;

/** What the picks played last, by node: one to a set of events, so that no two posts repeat. */
export type PickMemory = WeakMap<object, number[]>;

/** One file to be played `at` seconds after the event was posted. */
export interface LaidSound {
  file: string;
  at: number;
  gain: number;
  // Of the recorded speed
  rate: number;
  lowPass?: number;
  highPass?: number;
  loop?: { start: number; end: number };
  // Seconds it is heard (Infinity: until stopped)
  lasts: number;
}

export interface LayContext {
  switches: ReadonlyMap<string, string>;
  memory: PickMemory;
  random: () => number;
}

const WEIGHT = 50;

const between = ([a, b]: readonly [number, number], random: () => number) => a + (b - a) * random();

/** The sounds one play of `node` makes, begun `at` seconds after its event. */
export function laySounds(node: SoundNode, at: number, context: LayContext): LaidSound[] {
  const { random } = context;
  const starts = at + (node.delay ?? 0) + (node.delayRange ? between(node.delayRange, random) : 0);
  const all = (items: readonly SoundNode[]) =>
    items.flatMap((item) => laySounds(item, starts, context));
  switch (node.kind) {
    case 'sound': {
      const { file, seconds, gain = 1, gainRange, cents = 0, centsRange, lowPass, highPass } = node;
      const rate = 2 ** ((cents + (centsRange ? between(centsRange, random) : 0)) / 1200);
      const louder = gainRange ? 10 ** (between(gainRange, random) / 20) : 1;
      const rounds = node.rounds ?? 1;
      const [start, end] = node.loop ?? [0, seconds];
      const length = rounds === 0 ? Infinity : seconds + (rounds - 1) * (end - start);
      return [
        {
          file,
          at: starts,
          gain: gain * louder,
          rate,
          lowPass,
          highPass,
          ...(rounds !== 1 && { loop: { start, end } }),
          lasts: length / rate,
        },
      ];
    }
    case 'layer':
      return all(node.items);
    case 'switch': {
      const value = context.switches.get(node.group) ?? node.start;
      const taken =
        node.cases.find((row) => row.value === value) ?? node.cases.find((row) => row.default);
      return taken ? all(taken.items) : [];
    }
    case 'pick': {
      if (node.items.length === 0) return [];
      if (node.rounds === undefined) return laySounds(pickOne(node, context), starts, context);
      const laid: LaidSound[] = [];
      let next = starts;
      for (let round = 0; round < node.rounds && Number.isFinite(next); round++) {
        for (let i = 0; i < node.items.length; i++) {
          const sounds = laySounds(pickOne(node, context, i), next, context);
          laid.push(...sounds);
          next = Math.max(next, ...sounds.map((sound) => sound.at + sound.lasts));
          if (!Number.isFinite(next)) break;
        }
      }
      return laid;
    }
  }
}

// The item a pick plays this time; `inRound`, how many of its round it has played already
function pickOne(
  node: Extract<SoundNode, { kind: 'pick' }>,
  { memory, random }: LayContext,
  inRound?: number,
): SoundNode {
  const { items, order, avoid = 0 } = node;
  let played = memory.get(node);
  if (!played) memory.set(node, (played = []));
  let index: number;
  if (order === 'sequence') {
    index = ((played.at(-1) ?? -1) + 1) % items.length;
  } else {
    // What may not come again: the last few and, where each comes once, what its round has had
    const round = inRound ?? (order === 'shuffle' ? played.length % items.length : 0);
    const barred = new Set([
      ...(round > 0 ? played.slice(-round) : []),
      ...(inRound === undefined && avoid > 0 ? played.slice(-avoid) : []),
    ]);
    let open = items.map((_, i) => i).filter((i) => !barred.has(i));
    if (open.length === 0) open = items.map((_, i) => i).filter((i) => i !== played.at(-1));
    if (open.length === 0) open = [0];
    const weights = open.map((i) => items[i].weight ?? WEIGHT);
    let left = random() * weights.reduce((sum, weight) => sum + weight, 0);
    index = open[open.length - 1];
    for (let k = 0; k < open.length; k++) {
      left -= weights[k];
      if (left < 0) {
        index = open[k];
        break;
      }
    }
  }
  played.push(index);
  // Whole rounds are dropped, so that where a round stands is still told by the length
  if (played.length >= 3 * items.length) played.splice(0, items.length);
  return items[index];
}
