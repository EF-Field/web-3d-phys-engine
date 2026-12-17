import { sampleClipParameter, animatorHash } from '@animation/clip/parameters';
import type { AnimationClip } from '@animation/clip/types';
import {
  type ActionPart,
  FOOT_CURVE,
  type FootedClip,
  type JumpKind,
  type LocomotionFoot,
  type LocomotionGait,
  type LocomotionSet,
  type SlowGait,
} from '@animation/locomotion/graph';
import type { HGRPClipUse, HGRPLocomotionSlot } from '../formats/clips';

// A body type's shared locomotion clips (`_common/<bodyType>`) by the slot each fills in the
// locomotion graph (formats/clips.ts HGRPLocomotionSlot, from the clip index).

export const LOCOMOTION_STAND: HGRPLocomotionSlot = 'stand';
const CYCLES: Record<LocomotionGait, HGRPLocomotionSlot> = {
  walk: 'cycle.walk',
  run: 'cycle.run',
  sprint: 'cycle.sprint',
};
const GAITS = ['walk', 'run', 'sprint'] as const;
const FEET = ['l', 'r'] as const;
const STRAFES = { left: 'strafe.left', right: 'strafe.right', back: 'strafe.back' } as const;
const byGait = <T>(of: (gait: LocomotionGait) => T): Record<LocomotionGait, T> => ({
  walk: of('walk'),
  run: of('run'),
  sprint: of('sprint'),
});

/**
 * The starts out of a stand, by the turn toward the asked direction they are animated for
 * (radians, positive to the left: the clip turns the body by that much before it steps off).
 * A walk starts at 0°, 90° or 180° either way; a run or a sprint ahead, or over a shoulder
 * into the back half.
 */
const START_TURNS: Record<LocomotionGait, readonly number[]> = {
  walk: [0, 90, -90, 180, -180],
  run: [0, 135, -135],
  sprint: [0, 135, -135],
};
const STARTS = byGait((gait) =>
  START_TURNS[gait].map((degrees) => ({
    clip: `start.${gait}.${degrees}` as HGRPLocomotionSlot,
    turn: (degrees * Math.PI) / 180,
  })),
);
// The turns on the spot, by the turn they are animated for (radians, positive to the left)
const TURNS: readonly { clip: HGRPLocomotionSlot; at: number }[] = [-180, -90, 0, 90, 180].map(
  (degrees) => ({ clip: `turn.${degrees}`, at: (degrees * Math.PI) / 180 }),
);
// The turns about on the move, toward the side the clip turns to (`l` turns left). A run
// turns about with the sprint's: the set has no run pivot.
const PIVOTS: Record<'walk' | 'sprint', Record<LocomotionFoot, HGRPLocomotionSlot>> = {
  walk: { l: 'pivot.walk.l', r: 'pivot.walk.r' },
  sprint: { l: 'pivot.sprint.l', r: 'pivot.sprint.r' },
};
// The cycles leaning into a turn, toward the side the clip names
const LEANS = byGait((gait) => FEET.map((side): HGRPLocomotionSlot => `lean.${gait}.${side}`));
// The stops, one per foot it plants; a body type may lack one or both of a gait's
const STOPS = byGait((gait) => FEET.map((foot): HGRPLocomotionSlot => `stop.${gait}.${foot}`));
// The slowdowns into the next slower gait, by the gait they slow from, one per foot they step
// off
const SLOWDOWNS: Record<SlowGait, readonly HGRPLocomotionSlot[]> = {
  run: FEET.map((foot): HGRPLocomotionSlot => `slow.run.${foot}`),
  sprint: FEET.map((foot): HGRPLocomotionSlot => `slow.sprint.${foot}`),
};
// The jumps by the ground speed they take off or land at, each with a clip per foot: the leg it
// holds up through the flight
const JUMP_STARTS: readonly JumpKind[] = ['idle', 'run', 'sprint'];
const JUMP_LANDS: readonly JumpKind[] = ['idle', 'walk', 'run', 'sprint'];
// The dodges: forward (asked on the move) and back (from a stand). The set holds each off either
// foot and in variants with the same root motion and foot marks; which of them plays is in the
// dodge skill's data, which the asset set lacks, so one stands for all
const DODGES = { forward: 'dodge.forward', back: 'dodge.back' } as const;

/** Every slot a locomotion set may fill; a body type fills a subset of them. */
export const LOCOMOTION_SLOTS: readonly HGRPLocomotionSlot[] = [
  LOCOMOTION_STAND,
  ...Object.values(CYCLES),
  ...Object.values(LEANS).flat(),
  ...Object.values(STRAFES),
  ...TURNS.map((turn) => turn.clip),
  ...Object.values(PIVOTS).flatMap((sides) => Object.values(sides)),
  ...GAITS.flatMap((gait) => [...STARTS[gait].map((start) => start.clip), ...STOPS[gait]]),
  ...Object.values(SLOWDOWNS).flat(),
  ...Object.values(DODGES),
  ...FEET.flatMap((foot): HGRPLocomotionSlot[] => [
    ...JUMP_STARTS.map((kind): HGRPLocomotionSlot => `takeoff.${kind}.${foot}`),
    ...JUMP_LANDS.map((kind): HGRPLocomotionSlot => `land.${kind}.${foot}`),
    `fall.${foot}`,
    `dash.${foot}`,
  ]),
];

/**
 * A body type's locomotion set. `clip` gives the clip filling a slot, undefined where the body
 * type lacks it; `named` gives the name the graph plays it by.
 */
export function hgrpLocomotionSet(
  bodyType: string,
  clip: (slot: HGRPLocomotionSlot) => AnimationClip | undefined,
  named: (slot: HGRPLocomotionSlot) => string,
): LocomotionSet {
  const has = (slot: HGRPLocomotionSlot) => clip(slot) !== undefined;
  const needed = (slot: HGRPLocomotionSlot): string => {
    if (!has(slot)) throw new Error(`[hgrp] ${bodyType} has no ${slot} clip`);
    return named(slot);
  };
  const footHash = animatorHash(FOOT_CURVE);
  const footedClip = (slot: HGRPLocomotionSlot): FootedClip | undefined => {
    const found = clip(slot);
    return found && { clip: named(slot), foot: sampleClipParameter(found.parameters, footHash, 0) };
  };
  const byFoot = <T>(of: (foot: LocomotionFoot) => T | undefined) => {
    const sides: Partial<Record<LocomotionFoot, T>> = {};
    for (const foot of FEET) {
      const value = of(foot);
      if (value !== undefined) sides[foot] = value;
    }
    return sides;
  };
  const jumpClips = (kinds: readonly JumpKind[], phase: 'takeoff' | 'land') => {
    const byKind: Partial<Record<JumpKind, Partial<Record<LocomotionFoot, FootedClip>>>> = {};
    for (const kind of kinds)
      byKind[kind] = byFoot((foot) => footedClip(`${phase}.${kind}.${foot}`));
    return byKind;
  };
  const ifHas = (slot: HGRPLocomotionSlot) => (has(slot) ? named(slot) : undefined);

  // The set's strafes are a battle walk: taken at the cadence of the run, the gait they break off
  const strafe = () => {
    const steps = clip(STRAFES.left);
    const run = clip(CYCLES.run);
    if (!steps || !run || !has(STRAFES.right) || !has(STRAFES.back)) return undefined;
    return {
      left: named(STRAFES.left),
      right: named(STRAFES.right),
      back: named(STRAFES.back),
      rate: steps.duration / run.duration,
    };
  };

  return {
    idle: needed(LOCOMOTION_STAND),
    cycles: byGait((gait) => needed(CYCLES[gait])),
    leans: byGait((gait) => byFoot((side) => ifHas(`lean.${gait}.${side}`))),
    strafe: strafe(),
    starts: byGait((gait) =>
      STARTS[gait]
        .filter((start) => has(start.clip))
        .map((start) => ({ clip: named(start.clip), turn: start.turn })),
    ),
    stops: byGait((gait) => STOPS[gait].filter(has).map(named)),
    slowdowns: {
      run: SLOWDOWNS.run.filter(has).map(named),
      sprint: SLOWDOWNS.sprint.filter(has).map(named),
    },
    turns: TURNS.filter((turn) => has(turn.clip)).map((turn) => ({
      clip: named(turn.clip),
      at: turn.at,
    })),
    pivots: {
      walk: byFoot((side) => ifHas(PIVOTS.walk[side])),
      sprint: byFoot((side) => ifHas(PIVOTS.sprint[side])),
    },
    jumps: {
      starts: jumpClips(JUMP_STARTS, 'takeoff'),
      falls: byFoot((foot) => ifHas(`fall.${foot}`)),
      lands: jumpClips(JUMP_LANDS, 'land'),
    },
    actions: {
      skills: {},
      combo: [],
      dodge: { forward: ifHas(DODGES.forward), back: ifHas(DODGES.back) },
      dash: byFoot((foot) => footedClip(`dash.${foot}`)),
    },
  };
}

// A clip of the character's own, as the clip index describes it
interface DescribedClip {
  name: string;
  use?: HGRPClipUse;
}

/**
 * The normal attack and the skill among a character's own clips, for a character without
 * skill data (combat.ts reads them from it): each a whole clip, the attack's segments in combo
 * order, a skill animated in parts standing by its first.
 */
export function hgrpActionClips(
  clips: readonly DescribedClip[],
): Pick<NonNullable<LocomotionSet['actions']>, 'skills' | 'combo' | 'keys'> {
  const ordered = (kind: 'attack' | 'skill') =>
    clips
      .flatMap((clip) =>
        clip.use?.kind === kind ? [{ name: clip.name, order: clip.use.order }] : [],
      )
      .sort((a, b) => a.order - b.order)
      .map((entry) => entry.name);
  // A clip stands for the skill that plays it alone, named after it
  const combo = ordered('attack');
  const skill = ordered('skill')[0];
  const played = skill ? [...combo, skill] : combo;
  return {
    skills: Object.fromEntries(played.map((clip): [string, ActionPart[]] => [clip, [{ clip }]])),
    combo,
    ...(skill ? { keys: { skill: [skill] } } : {}),
  };
}

/**
 * A character's own personality clips, by the gait each adds to: an additive body layer plays
 * them over the body type's locomotion.
 */
export function hgrpPersonalityClips(
  clips: readonly DescribedClip[],
): NonNullable<LocomotionSet['personality']> {
  const personality: NonNullable<LocomotionSet['personality']> = {};
  for (const clip of clips) {
    if (clip.use?.kind === 'personality') personality[clip.use.gait] = clip.name;
  }
  return personality;
}
