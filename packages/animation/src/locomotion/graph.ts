import type {
  AnimCondition,
  AnimGraphDef,
  AnimLayerDef,
  AnimNodeDef,
  AnimTransitionDef,
} from '../graph/graph';

/**
 * A humanoid locomotion graph, built from a clip set (LocomotionSet) by the roles its clips play:
 * gait cycles, starts, stops, turns on the spot, pivots, jumps. The rules follow the clips' own
 * curves (Unity Animator parameters authored on the set's locomotion clips): the phase curve keeps
 * feet in step across states, the foot mark picks the foot a jump goes off, and the block curve
 * holds a clip until it may hand over.
 */

export type LocomotionGait = 'walk' | 'run' | 'sprint';
export type LocomotionFoot = 'l' | 'r';
// A gait with a slower one to slow down into
export type SlowGait = 'run' | 'sprint';
// The speed a jump takes off or lands at: a stand's, or a gait's
export type JumpKind = 'idle' | LocomotionGait;

/**
 * A stretch of a clip an action plays. An action animated in parts (a skill that plays a
 * start, then its end; an attack slowed down for a few frames) plays them in turn, each
 * handing over to the next at its `to`.
 */
export interface ActionPart {
  clip: string;
  // Normalized times of the clip the part begins at and hands over at; default 0 and 1. Past
  // 1 the clip wraps where it loops and holds its last frame otherwise.
  from?: number;
  to?: number;
  // Clip seconds per second; default 1
  speed?: number;
  // Whether the clip loops (its own loopTime); default false
  loop?: boolean;
  // Crossfade from the previous part, seconds; default 0
  blend?: number;
}

// A clip and the foot mark it begins on (its FOOT_CURVE at 0; undefined where it carries none)
export interface FootedClip {
  clip: string;
  foot: number | undefined;
}

/**
 * The clips of a locomotion set by the role each plays, by clip name. A role the set lacks is
 * left out (an empty list, a missing key); the stand, the cycles and a start of each gait are
 * required.
 */
export interface LocomotionSet {
  idle: string;
  // The in-place cycles, blended by ground speed in step
  cycles: Readonly<Record<LocomotionGait, string>>;
  // Each gait's cycle leaning into a turn toward either side, in step with the cycle
  leans?: Partial<Record<LocomotionGait, Partial<Record<LocomotionFoot, string>>>>;
  // The steps a body takes without facing the way it goes, in step with the cycles, played
  // `rate` times as fast as they are animated
  strafe?: { left: string; right: string; back: string; rate: number };
  // Each gait's starts out of a stand, by the turn toward the asked direction they are
  // animated for (radians, positive to the left)
  starts: Readonly<Record<LocomotionGait, readonly { clip: string; turn: number }[]>>;
  // Each gait's stops, one per foot it plants
  stops: Readonly<Record<LocomotionGait, readonly string[]>>;
  // The slowdowns into the next slower gait while moving on, by the gait they slow from, one
  // per foot they step off: carried by their root motion, in phase with the cycles
  slowdowns?: Partial<Record<SlowGait, readonly string[]>>;
  // The turns on the spot by the turn they are animated for (radians, positive to the left),
  // ascending
  turns: readonly { clip: string; at: number }[];
  // The turns about on the move toward each side: a walk's, and the one for a run or sprint
  pivots: Partial<Record<'walk' | 'sprint', Partial<Record<LocomotionFoot, string>>>>;
  // The suffix foot of a jump's clips is the leg it holds up through the flight
  jumps: {
    starts: Partial<Record<JumpKind, Partial<Record<LocomotionFoot, FootedClip>>>>;
    falls: Partial<Record<LocomotionFoot, string>>;
    lands: Partial<Record<JumpKind, Partial<Record<LocomotionFoot, FootedClip>>>>;
  };
  // The character's own manner of standing and moving, added over the set's as an additive body
  // layer: an additive clip per gait, each with an additive reference pose
  personality?: Partial<Record<'idle' | LocomotionGait, string>>;
  // What the character does standing its ground: the skills it casts, the dodge (forward on
  // the move, back from a stand) and the dash
  actions?: {
    // Every skill the character casts with an animation, by id: the parts it plays. The id
    // names the skill's states (ACTION_STATES.cast).
    skills: Readonly<Record<string, readonly ActionPart[]>>;
    // The attack segments, skills of `skills` in combo order: every skill the attack key
    // reaches. The caller chains them (COMBO_PARAM).
    combo: readonly string[];
    // The skills each skill key may cast; the key's KEY_CAST_PARAMS parameter names the one it
    // casts now by its index here
    keys?: Partial<Record<SkillKey, readonly string[]>>;
    // Where a skill's timeline may be cut forward to (JUMP_PARAM)
    jumps?: readonly ActionJump[];
    // The attack asked in the air (with the set's jumps): `skill`'s parts played in turn from
    // any state in the air, the last playing on until the character is down, then the skill
    // `end` (one of `skills`) played from the landing as any other skill, but that no attack cuts
    // short: the plunge finishes in it
    plunge?: { skill: string; parts: readonly ActionPart[]; end: string };
    dodge?: { forward?: string; back?: string };
    // The dash a tap of the dodge key makes on the move, by the foot it goes off
    dash?: Partial<Record<LocomotionFoot, FootedClip>>;
  };
  // The combat modes that stand and dodge their own way: while a mode's MODE_PARAM is raised
  // the locomotion gives way to its stand (the character moved by the code under it) and a
  // dodge plays its own
  modes?: readonly LocomotionMode[];
}

export interface LocomotionMode {
  id: string;
  stand: string;
  dodge?: { forward?: string; back?: string };
}

// The keys a skill is cast on
export const SKILL_KEYS = ['skill', 'ultimate', 'comboSkill'] as const;
export type SkillKey = (typeof SKILL_KEYS)[number];

/**
 * A cut forward along a skill's timeline: out of its parts `from` (indices) into part `to`,
 * entered at the normalized time `at` of that part's clip, when JUMP_PARAM asks for it. The
 * part plays on from there as it does after its predecessor (ACTION_STATES.jumped names the
 * state it plays in).
 */
export interface ActionJump {
  skill: string;
  from: readonly number[];
  to: number;
  at: number;
}

/** The graph's parameters, as LocomotionAnimComponent names them for LocomotionAnimSystem. */
export const LOCOMOTION_PARAMS = {
  speed: 'speed',
  pace: 'pace',
  slowing: 'slowing',
  lean: 'lean',
  moving: 'moving',
  turn: 'turn',
  strafing: 'strafing',
  backing: 'backing',
  side: 'side',
  back: 'back',
  gait: 'gait',
  jumping: 'jumping',
  falling: 'falling',
  high: 'high',
} as const;
export const TURN_IN_PLACE_PARAMS = {
  face: 'face',
  angleA: 'turnA',
  angleB: 'turnB',
  onA: 'turnOnA',
  again: 'turnAgain',
} as const;
export const ACTION_PARAMS = {
  attack: 'attack',
  skill: 'skill',
  ultimate: 'ultimate',
  comboSkill: 'comboSkill',
  dodge: 'dodge',
  // A direction pressed since the state began: cuts an attack or the skill short
  steer: 'steer',
} as const;
// Float per skill key: the skill an ask of the key casts, by its index in the set's
// `actions.keys`; one it holds no state for (out of range) casts none
export const KEY_CAST_PARAMS: Readonly<Record<SkillKey, string>> = {
  skill: 'skillCast',
  ultimate: 'ultimateCast',
  comboSkill: 'comboSkillCast',
};
// Float: the jump asked along the skill under way, its index in the set's `actions.jumps` + 1;
// 0 for none
export const JUMP_PARAM = 'jump';
// Float: the combo segment an attack asked now plays, counted from 0. The graph only follows
// it; which segment comes next, and for how long a chain stays open, is the caller's.
export const COMBO_PARAM = 'combo';
// Bool: an attack asked during a segment may cut it short now. Out of anything else an
// attack is taken at once.
export const COMBO_OPEN_PARAM = 'comboOpen';

// Bool per mode of the set's `modes`: the mode is on
export const MODE_PARAM = (mode: string) => `mode:${mode}`;
// The states a mode of the set's `modes` plays in
export const MODE_STATES = {
  stand: (mode: string) => `mode:${mode}`,
  dodge: (mode: string, way: 'forward' | 'back') => `mode:${mode}:dodge_${way}`,
} as const;

// The root states the set's actions play in: a skill's (its id), the dodges' and the dash off
// each foot
export const ACTION_STATES = {
  cast: (skill: string) => skill,
  // The state of an action's part k (from 0): an action plays its parts in turn
  part: (action: string, k: number) => (k === 0 ? action : `${action}_${k + 1}`),
  // The state part k plays in when a jump cut into it (ActionJump)
  jumped: (action: string, k: number) => `${action}_${k + 1}@jump`,
  dodgeBack: 'dodge_back',
  dodgeForward: 'dodge_forward',
  dash: (foot: LocomotionFoot) => `dash_${foot}`,
} as const;

const GAITS = ['walk', 'run', 'sprint'] as const;
const FEET = ['l', 'r'] as const;
// The clips' numbering of the gaits (their GaitMark curve); LocomotionAnimSystem's too
const GAIT_MARK: Record<LocomotionGait, number> = { walk: 1, run: 2, sprint: 3 };
// The phase curve the gait cycles, starts and stops carry: 0 → 1 over a cycle, from the left
// foot's step
const PHASE_CURVE = 'SG_TimeRef';
// The curve marking which foot a clip stands on (its sign); a jump start begins on its own
export const FOOT_CURVE = 'SG_FootMark';
// Held at 1 while a clip must play on, 0 once it may hand over
const BLOCK_CURVE = 'BlockTransition';
// Raised while a turn just entered may still take a new angle; another turn follows only
// after it
const NEW_TURN_CURVE = 'isDuringNewTurnInsitu';
// A stand turns toward a way to face further off than this; nearer, it stays as it is (the least
// angle a turn chains on)
const TURN_ABOVE = (20 * Math.PI) / 180;
// Moving, an asked direction further off the facing than this turns about with a pivot; the
// authored threshold (CharacterPivotComponentData.minPivotAngle) is not in the export
const PIVOT_ABOVE = (3 * Math.PI) / 4;
// A walk's pivot has turned about by half its length and walks on in step from there
const WALK_PIVOT_EXIT = 0.5;
// Crossfade lengths, seconds
const START_BLEND = 0.15;
const CYCLE_BLEND = 0.2;
const SETTLE_BLEND = 0.3;
// How long the pose an action was cut short in takes to settle into what cut it (inertial)
const INTERRUPT_BLEND = 0.3;
// A start hands over to the cycle, and a stop settles into the stand, this far through
const START_EXIT = 0.9;
const STOP_EXIT = 0.9;
// A jump's start goes into the fall this far through, if the character is still in the air
const JUMP_EXIT = 0.9;
// Back on the ground: neither in a jump nor in a fall
const DOWN: readonly AnimCondition[] = [
  { param: LOCOMOTION_PARAMS.jumping, op: '==', value: false },
  { param: LOCOMOTION_PARAMS.falling, op: '==', value: false },
];

const STRAFE = 'strafe';
const STRAFING = { param: LOCOMOTION_PARAMS.strafing, op: '==', value: true } as const;

/** Adds the strafe and its transitions from and to the locomotion (see locomotionGraph). */
function strafeState(
  set: LocomotionSet,
  states: Record<string, AnimNodeDef>,
  transitions: AnimTransitionDef[],
): void {
  if (!set.strafe) return;
  const { left, right, back, rate } = set.strafe;
  const steps = (clip: string) => ({ kind: 'clip', clip, speed: rate }) as const;
  const locomotion = Object.keys(states);
  states[STRAFE] = {
    kind: 'blend1d',
    param: LOCOMOTION_PARAMS.side,
    sync: PHASE_CURVE,
    children: [
      { at: -1, node: steps(right) },
      {
        at: 0,
        node: {
          kind: 'blend1d',
          param: LOCOMOTION_PARAMS.back,
          children: [
            { at: 0, node: { kind: 'clip', clip: set.idle } },
            { at: 1, node: steps(back) },
          ],
        },
      },
      { at: 1, node: steps(left) },
    ],
  };
  const moving = { param: LOCOMOTION_PARAMS.moving, op: '==' } as const;
  const ahead = { ...STRAFING, value: false } as const;
  const blend = { duration: CYCLE_BLEND, sync: PHASE_CURVE };
  transitions.unshift(
    ...locomotion.map((from) => ({ from, to: STRAFE, when: [STRAFING], ...blend })),
  );
  transitions.push(
    { from: STRAFE, to: 'move', when: [{ ...moving, value: true }, ahead], ...blend },
    { from: STRAFE, to: 'idle', when: [{ ...moving, value: false }], duration: SETTLE_BLEND },
  );
}

// A gait's cycle, blended between its leans by LOCOMOTION_PARAMS.lean where the set has both
function cycleOf(set: LocomotionSet, gait: LocomotionGait): AnimNodeDef {
  const cycle = { kind: 'clip', clip: set.cycles[gait] } as const;
  const leans = set.leans?.[gait];
  if (!leans?.l || !leans.r) return cycle;
  return {
    kind: 'blend1d',
    param: LOCOMOTION_PARAMS.lean,
    children: [
      { at: -1, node: { kind: 'clip', clip: leans.r } },
      { at: 0, node: cycle },
      { at: 1, node: { kind: 'clip', clip: leans.l } },
    ],
  };
}

/**
 * The locomotion state machine of a clip set: stand, start, move, stop, jump, attack. `jumps`,
 * `turns` and `actions` are whether the set can jump, turn on the spot and attack or use its
 * skill. The parameters are LOCOMOTION_PARAMS, TURN_IN_PLACE_PARAMS and ACTION_PARAMS, which
 * LocomotionAnimSystem drives.
 *
 * - **idle** stands; asked to move, it starts in the asked gait toward the asked direction;
 *   asked to face further off than TURN_ABOVE (a tapped direction), it turns on the spot.
 * - **turn_a / turn_b** turn on the spot (the set's turns blended by the turn's angle, its root motion
 *   warped onto it), alternately, so that a turn can follow one that has not faded out yet
 *   when the way to face moves on; once it stops blocking it starts as the stand does when
 *   asked to move, and settles into the stand at its end.
 * - **start_<gait>_<i>** steps off (the set's starts, the nearest turn), moved by the code; near its end it hands over to
 *   the cycle in step, or stops if let go.
 * - **move** is the gait cycles blended by speed, in step (the stand at 0, so slowing below a
 *   walk eases into it), each leaning into a turn by LOCOMOTION_PARAMS.lean through the set's
 *   leans (-1 fully to the right, 1 to the left); let go, it stops in the gait it is closest to, or settles to the stand
 *   when barely moving.
 * - **pivot_<kind>_<side>** turns about while moving, or stopping, asked further off than
 *   PIVOT_ABOVE: a walk's pivot at a walk, the sprint's above it; it goes on into the cycle
 *   in step, or stops if let go.
 * - **strafe** steps sideways and backward under a body that faces another way than it goes
 *   (LOCOMOTION_PARAMS.strafing, where the set has the steps), blended by the share of either and
 *   in step with the cycles; every locomotion state goes into it at once.
 * - **slow_<gait>** slows from the gait into the next slower one while moving on, while a
 *   slower gait is asked and the code brings the speed down to it from above the midpoint of
 *   their speeds (the set's slowdowns, the foot
 *   picked in step), carried by its root motion; it goes on into the cycle in step, back at
 *   once if the faster gait is asked again, or stops in the slower gait if let go.
 * - **stop_<gait>** brakes on the foot the cycle stands on (a select of the gait's stops,
 *   entered in step), carried by its root motion; it settles into the stand, or goes back to
 *   the cycle when asked to move again. A gait without stops of its own stops with the next
 *   slower gait's.
 * - **jump_<kind>_<foot>** takes off from any state on the ground, the kind nearest the
 *   ground speed, off the foot the source stands on (its foot mark, where it has one); held in
 *   the air it goes into **fall_<foot>**, and back on the ground into **land_<kind>_<foot>**,
 *   which hands over to the cycle in step once it stops blocking, or settles into the stand.
 *   A fall the character did not jump into (LOCOMOTION_PARAMS.falling) goes straight into
 *   **fall_<foot>** from the locomotion; an action it happens in plays on, and the fall is
 *   taken up once the action hands back to the locomotion.
 * - **<skill>** (each skill of the set's actions, by its id) is entered from the locomotion
 *   when asked and plays its parts in turn (**<skill>_<k>** after the first) to the last one's
 *   end, then moves on when moving or goes into the stand: barely moving it steps off as the
 *   stand does (the start toward the asked turn), else into the cycle. An attack plays segment
 *   COMBO_PARAM of the combo; a skill key the skill its KEY_CAST_PARAMS parameter names.
 *   Anything asked cuts them short at once: another skill, a dodge, a jump, a direction
 *   pressed during them (moving on the same way), or an attack (the segment asked, out of a skill or
 *   a dodge as from the locomotion; from an attack once COMBO_OPEN_PARAM lets it). JUMP_PARAM
 *   cuts a skill forward along its own timeline (**<skill>_<k>@jump**). How long the player is
 *   held off an action before anything is asked is the caller's (LocomotionAnimComponent.holds).
 * - **dodge_back** (asked from a stand), **dash_<foot>** (asked on the move, off the foot the
 *   source stands on) and **dodge_forward** (asked moving out of an attack or the skill) hand
 *   over to the cycle once they stop blocking, or settle into the stand at their end; out of
 *   one, the actions are entered once it stops blocking.
 */
export function locomotionGraph(
  name: string,
  set: LocomotionSet,
  gaitSpeeds: Readonly<Record<LocomotionGait, number>>,
): {
  graph: AnimGraphDef;
  jumps: boolean;
  turns: boolean;
  actions: boolean;
  // Each attack segment's states, its parts in order
  combo: readonly (readonly string[])[];
  // Each skill's states by its id, its parts in order
  casts: Readonly<Record<string, readonly string[]>>;
  // The states that play on an action begun in another (its later parts), by that state
  continues: Readonly<Record<string, string>>;
} {
  const states: Record<string, AnimNodeDef> = {
    idle: { kind: 'clip', clip: set.idle },
    move: {
      kind: 'blend1d',
      param: LOCOMOTION_PARAMS.speed,
      sync: PHASE_CURVE,
      children: [
        { at: 0, node: { kind: 'clip', clip: set.idle } },
        ...GAITS.map((gait) => ({ at: gaitSpeeds[gait], node: cycleOf(set, gait) })),
      ],
    },
  };
  const transitions: AnimTransitionDef[] = [];
  const moving = { param: LOCOMOTION_PARAMS.moving, op: '==', value: true } as const;
  const still = { param: LOCOMOTION_PARAMS.moving, op: '==', value: false } as const;
  const released = { curve: BLOCK_CURVE, op: '<', value: 0.5 } as const;

  const turnStates = turnInPlaceStates(set, states, transitions, still);

  // Each gait's stop state, or the next slower gait's where it has none
  const stopOf = {} as Record<LocomotionGait, string>;
  for (const gait of GAITS) {
    const stops = set.stops[gait];
    if (stops.length > 0) {
      stopOf[gait] = `stop_${gait}`;
      states[stopOf[gait]] = {
        kind: 'select',
        children: stops.map((name) => ({ kind: 'clip', clip: name, loop: false })),
      };
    } else {
      const slower = GAITS[GAITS.indexOf(gait) - 1];
      if (!slower) throw new Error(`${name}: no ${gait} stop`);
      stopOf[gait] = stopOf[slower];
    }
  }

  // Every start, with what asks for it: moving in its gait toward its share of the turns
  const startEntries: StartEntry[] = [];
  for (const gait of GAITS) {
    const starts = set.starts[gait];
    if (starts.length === 0) throw new Error(`${name}: no ${gait} start`);
    starts.forEach((start, i) => {
      const state = `start_${gait}_${i}`;
      states[state] = { kind: 'clip', clip: start.clip, loop: false };
      // The asked turn falls in this start's share: nearer its turn than any other's
      const when: AnimCondition[] = [
        moving,
        { param: LOCOMOTION_PARAMS.gait, op: '==', value: GAIT_MARK[gait] },
      ];
      for (const other of starts) {
        if (other === start) continue;
        const border = (start.turn + other.turn) / 2;
        when.push({
          param: LOCOMOTION_PARAMS.turn,
          op: other.turn > start.turn ? '<' : '>=',
          value: border,
        });
      }
      startEntries.push({ to: state, when });
      transitions.push(
        { from: 'idle', to: state, when, duration: START_BLEND },
        ...turnStates.map((from) => ({
          from,
          to: state,
          when: [...when, released],
          duration: START_BLEND,
        })),
        { from: state, to: 'move', exitTime: START_EXIT, duration: CYCLE_BLEND, sync: PHASE_CURVE },
        { from: state, to: stopOf[gait], when: [still], duration: CYCLE_BLEND, sync: PHASE_CURVE },
      );
    });
  }

  // Let go in the cycle: settle when barely moving, else stop in the nearest gait
  transitions.push({
    from: 'move',
    to: 'idle',
    when: [still, { param: LOCOMOTION_PARAMS.speed, op: '<', value: gaitSpeeds.walk / 2 }],
    duration: SETTLE_BLEND,
  });
  GAITS.forEach((gait, i) => {
    const when: AnimCondition[] = [still];
    const slower = GAITS[i - 1];
    const faster = GAITS[i + 1];
    if (slower) {
      when.push({
        param: LOCOMOTION_PARAMS.speed,
        op: '>=',
        value: (gaitSpeeds[slower] + gaitSpeeds[gait]) / 2,
      });
    }
    if (faster) {
      when.push({
        param: LOCOMOTION_PARAMS.speed,
        op: '<',
        value: (gaitSpeeds[gait] + gaitSpeeds[faster]) / 2,
      });
    }
    transitions.push({
      from: 'move',
      to: stopOf[gait],
      when,
      duration: CYCLE_BLEND,
      sync: PHASE_CURVE,
    });
  });
  for (const stop of new Set(Object.values(stopOf))) {
    transitions.push(
      { from: stop, to: 'move', when: [moving], duration: CYCLE_BLEND, sync: PHASE_CURVE },
      { from: stop, to: 'idle', exitTime: STOP_EXIT, duration: SETTLE_BLEND },
    );
  }

  pivotStates(set, gaitSpeeds, stopOf, states, transitions);
  slowdownStates(set, gaitSpeeds, stopOf, states, transitions);
  strafeState(set, states, transitions);

  const locomotion = Object.keys(states);
  // An action is on the ground: a jump takes off from it at once
  const actions = actionStates(set, gaitSpeeds, startEntries, states, transitions);
  const grounded = Object.keys(states);
  const airborne = new Set(
    jumpStates(set, gaitSpeeds, grounded, locomotion, stopOf, states, transitions),
  );
  const jumps = airborne.size > 0;
  const plunge = jumps ? plungeStates(set, actions, airborne, states, transitions) : [];
  for (const state of plunge) airborne.add(state);
  modeStates(set, actions, locomotion, states, transitions);
  actionEntries(actions, airborne, states, transitions);
  const casts = { ...actions.casts };
  const continues = { ...actions.continues };
  if (plunge.length > 0) {
    const [first, ...later] = plunge;
    casts[set.actions!.plunge!.skill] = plunge;
    for (const state of later) continues[state] = first;
  }

  return {
    graph: {
      name,
      params: {
        [LOCOMOTION_PARAMS.speed]: { type: 'float' },
        [LOCOMOTION_PARAMS.pace]: { type: 'float' },
        [LOCOMOTION_PARAMS.slowing]: { type: 'bool' },
        [LOCOMOTION_PARAMS.lean]: { type: 'float' },
        [LOCOMOTION_PARAMS.moving]: { type: 'bool' },
        [LOCOMOTION_PARAMS.turn]: { type: 'float' },
        [LOCOMOTION_PARAMS.strafing]: { type: 'bool' },
        [LOCOMOTION_PARAMS.backing]: { type: 'bool' },
        [LOCOMOTION_PARAMS.side]: { type: 'float' },
        [LOCOMOTION_PARAMS.back]: { type: 'float' },
        [LOCOMOTION_PARAMS.gait]: { type: 'float' },
        [LOCOMOTION_PARAMS.jumping]: { type: 'bool' },
        [LOCOMOTION_PARAMS.falling]: { type: 'bool' },
        [LOCOMOTION_PARAMS.high]: { type: 'bool' },
        [TURN_IN_PLACE_PARAMS.face]: { type: 'float' },
        [TURN_IN_PLACE_PARAMS.angleA]: { type: 'float' },
        [TURN_IN_PLACE_PARAMS.angleB]: { type: 'float' },
        [TURN_IN_PLACE_PARAMS.onA]: { type: 'bool' },
        [TURN_IN_PLACE_PARAMS.again]: { type: 'bool' },
        [ACTION_PARAMS.attack]: { type: 'bool' },
        [ACTION_PARAMS.skill]: { type: 'bool' },
        [ACTION_PARAMS.ultimate]: { type: 'bool' },
        [ACTION_PARAMS.comboSkill]: { type: 'bool' },
        ...Object.fromEntries(
          SKILL_KEYS.map((key) => [KEY_CAST_PARAMS[key], { type: 'float' } as const]),
        ),
        [JUMP_PARAM]: { type: 'float' },
        [ACTION_PARAMS.dodge]: { type: 'bool' },
        [ACTION_PARAMS.steer]: { type: 'bool' },
        [COMBO_PARAM]: { type: 'float' },
        [COMBO_OPEN_PARAM]: { type: 'bool' },
        ...Object.fromEntries(
          (set.modes ?? []).map((mode) => [MODE_PARAM(mode.id), { type: 'bool' } as const]),
        ),
      },
      root: { kind: 'stateMachine', entry: 'idle', states, transitions },
      layers: set.personality ? personalityLayers(set.personality) : [],
    },
    jumps,
    turns: turnStates.length > 0,
    actions: actions.kinds.size > 0,
    combo: actions.combo,
    casts,
    continues,
  };
}

// The curve a clip suppresses the personality layer with: its weight is 1 − the curve's blended
// value. The gait cycles do not carry it; starts, landings and pivots ramp it, jumps hold it at 1.
const PERSONALITY_SUPPRESS_CURVE = 'LoopBodyAddWeight';
// The personality layer's crossfades, seconds: into a gait, and back to the stand (the
// controller's LoopBodyAddLayer transitions)
const PERSONALITY_GAIT_BLEND = 0.3;
const PERSONALITY_SETTLE_BLEND = 0.6;

/**
 * The personality layer over a set: a stand clip and a cycle clip per gait, added over what
 * the set plays. The state follows the asked gait while moving and the stand otherwise; a
 * gait's clip plays in step with the cycle under it (its normalized time is the root's
 * PHASE_CURVE), the stand's on its own clock.
 */
function personalityLayers(personality: NonNullable<LocomotionSet['personality']>): AnimLayerDef[] {
  const states: Record<string, AnimNodeDef> = {};
  const transitions: AnimTransitionDef[] = [];
  if (personality.idle) {
    states.idle = { kind: 'clip', clip: personality.idle };
    transitions.push({
      from: '*',
      to: 'idle',
      when: [{ param: LOCOMOTION_PARAMS.moving, op: '==', value: false }],
      duration: PERSONALITY_SETTLE_BLEND,
    });
  }
  for (const gait of GAITS) {
    const clip = personality[gait];
    if (!clip) continue;
    states[gait] = { kind: 'clip', clip, phase: PHASE_CURVE };
    transitions.push({
      from: '*',
      to: gait,
      when: [
        { param: LOCOMOTION_PARAMS.moving, op: '==', value: true },
        { param: LOCOMOTION_PARAMS.gait, op: '==', value: GAIT_MARK[gait] },
      ],
      duration: PERSONALITY_GAIT_BLEND,
    });
  }
  const names = Object.keys(states);
  if (names.length === 0) return [];
  return [
    {
      name: 'personality',
      blending: 'additive',
      weight: { curve: PERSONALITY_SUPPRESS_CURVE, scale: -1, offset: 1 },
      root: { kind: 'stateMachine', entry: names[0], states, transitions },
    },
  ];
}

// A start state and what asks for it
interface StartEntry {
  to: string;
  when: readonly AnimCondition[];
}

// What an action interrupts: the locomotion, an attack segment, a skill (its id), a dodge or
// dash
type ActionSource = 'locomotion' | 'attack' | 'dodge' | { skill: string };

// The action states (actionStates), by what they are, and the entries into them from each kind
// of state on the ground (actionEntries)
interface ActionStates {
  kinds: Map<string, Exclude<ActionSource, 'locomotion'>>;
  combo: readonly (readonly string[])[];
  casts: Readonly<Record<string, readonly string[]>>;
  continues: Readonly<Record<string, string>>;
  entries: {
    to: string;
    when: readonly AnimCondition[];
    from: (source: ActionSource) => boolean;
  }[];
}

const isSkill = (source: ActionSource): source is { skill: string } => typeof source === 'object';

/**
 * Adds the actions' states and the transitions out of them (see locomotionGraph). A skill
 * plays to its end unless cut short: an attack segment by the segment COMBO_PARAM names when an
 * attack is asked, either by moving on when a direction is pressed; a dodge or a dash plays until
 * its clip stops blocking. Each then moves on when moving (an attack or a skill through a start
 * when barely moving), else goes into the stand.
 */
function actionStates(
  set: LocomotionSet,
  gaitSpeeds: Readonly<Record<LocomotionGait, number>>,
  starts: readonly StartEntry[],
  states: Record<string, AnimNodeDef>,
  transitions: AnimTransitionDef[],
): ActionStates {
  const { skills = {}, combo = [], keys = {}, jumps = [], dodge, dash } = set.actions ?? {};
  const moving = { param: LOCOMOTION_PARAMS.moving, op: '==', value: true } as const;
  const still = { param: LOCOMOTION_PARAMS.moving, op: '==', value: false } as const;
  const pressed = { param: ACTION_PARAMS.steer, op: '==', value: true } as const;
  const released = { curve: BLOCK_CURVE, op: '<', value: 0.5 } as const;
  const asked = (param: string) => ({ param, op: '==', value: true }) as const;
  const kinds = new Map<string, Exclude<ActionSource, 'locomotion'>>();
  const entries: ActionStates['entries'] = [];
  const continues: Record<string, string> = {};
  const casts: Record<string, string[]> = {};
  const attacking = new Set(combo);

  // Moving on out of an action: where the code would move the character barely at all once the
  // action hands back (its pace, not the action's own motion), it steps off as a stand does (the
  // start of the asked gait toward the asked turn), else it goes on in the cycle
  const slow = { param: LOCOMOTION_PARAMS.pace, op: '<', value: gaitSpeeds.walk / 2 } as const;
  const goOn = (
    from: string,
    when: readonly AnimCondition[],
    how: Pick<AnimTransitionDef, 'duration' | 'exitTime' | 'inertial'>,
  ) => {
    if (states[STRAFE]) transitions.push({ from, to: STRAFE, when: [STRAFING, ...when], ...how });
    for (const start of starts) {
      transitions.push({ from, to: start.to, when: [...start.when, slow, ...when], ...how });
    }
    transitions.push({ from, to: 'move', when: [moving, ...when], ...how });
  };

  // A part's state: it hands over to the next part, a direction pressed cuts it short, and the
  // last ends the action
  const partState = (
    state: string,
    name: string,
    parts: readonly ActionPart[],
    k: number,
    kind: Exclude<ActionSource, 'locomotion'>,
  ) => {
    const part = parts[k];
    states[state] = {
      kind: 'clip',
      clip: part.clip,
      loop: part.loop ?? false,
      speed: part.speed ?? 1,
    };
    kinds.set(state, kind);
    if (state !== name) continues[state] = name;
    goOn(state, [pressed], { duration: INTERRUPT_BLEND, inertial: true });
    const exitTime = part.to ?? 1;
    const next = parts[k + 1];
    if (next) {
      transitions.push({
        from: state,
        to: ACTION_STATES.part(name, k + 1),
        exitTime,
        offset: next.from ?? 0,
        duration: next.blend ?? 0,
      });
    } else {
      goOn(state, [], { exitTime, duration: SETTLE_BLEND });
      transitions.push({ from: state, to: 'idle', exitTime, duration: SETTLE_BLEND });
    }
  };

  for (const [skill, parts] of Object.entries(skills)) {
    const name = ACTION_STATES.cast(skill);
    if (states[name]) throw new Error(`skill ${skill} is named like the locomotion state`);
    if (parts.length === 0) throw new Error(`${skill} plays no clip`);
    const kind = attacking.has(skill) ? 'attack' : { skill };
    casts[skill] = parts.map((_, k) => ACTION_STATES.part(name, k));
    parts.forEach((_, k) => partState(casts[skill][k], name, parts, k, kind));
  }

  jumps.forEach(({ skill, from, to, at }, i) => {
    const parts = skills[skill];
    if (!parts?.[to]) throw new Error(`a jump into ${skill} part ${to}, which it does not play`);
    const name = ACTION_STATES.cast(skill);
    const state = ACTION_STATES.jumped(name, to);
    partState(state, name, parts, to, kinds.get(name)!);
    for (const k of from) {
      transitions.push({
        from: ACTION_STATES.part(name, k),
        to: state,
        when: [{ param: JUMP_PARAM, op: '==', value: i + 1 }],
        offset: at,
        duration: INTERRUPT_BLEND,
        inertial: true,
      });
    }
  });

  const attacks = combo.map((skill) => {
    const states = casts[skill];
    if (!states) throw new Error(`attack segment ${skill} is not a skill of the set`);
    return states;
  });
  // A skill is entered from anything on the ground but itself
  for (const key of SKILL_KEYS) {
    (keys[key] ?? []).forEach((skill, i) => {
      if (!casts[skill]) throw new Error(`${key} casts ${skill}, which is not a skill of the set`);
      entries.push({
        to: ACTION_STATES.cast(skill),
        when: [asked(ACTION_PARAMS[key]), { param: KEY_CAST_PARAMS[key], op: '==', value: i }],
        from: (source) => !isSkill(source) || source.skill !== skill,
      });
    });
  }

  // A dodge from a stand steps back; asked on the move, the locomotion dashes on (off the foot
  // the source stands on, where both dashes and the source carry the foot mark), an attack or
  // a skill dodges forward
  const dodgeAsked = asked(ACTION_PARAMS.dodge);
  const ends = (state: string, clip: string) => {
    states[state] = { kind: 'clip', clip, loop: false };
    kinds.set(state, 'dodge');
    if (states[STRAFE]) {
      transitions.push({
        from: state,
        to: STRAFE,
        when: [STRAFING, released],
        duration: CYCLE_BLEND,
      });
    }
    transitions.push(
      { from: state, to: 'move', when: [moving, released], duration: CYCLE_BLEND },
      { from: state, to: 'idle', exitTime: 1, duration: SETTLE_BLEND },
    );
  };
  const anything = () => true;
  const acting = (source: ActionSource) => source !== 'locomotion';
  if (dodge?.back) {
    ends(ACTION_STATES.dodgeBack, dodge.back);
    const backing = { param: LOCOMOTION_PARAMS.backing, op: '==', value: true } as const;
    entries.push(
      { to: ACTION_STATES.dodgeBack, when: [dodgeAsked, still], from: anything },
      { to: ACTION_STATES.dodgeBack, when: [dodgeAsked, backing], from: anything },
    );
  }
  const dashes = FEET.flatMap((foot) => {
    const clip = dash?.[foot];
    return clip ? [{ foot, clip }] : [];
  });
  for (const { foot, clip } of dashes) ends(ACTION_STATES.dash(foot), clip.clip);
  const forward = dodge?.forward;
  if (forward) ends(ACTION_STATES.dodgeForward, forward);
  const onTheMove = [dodgeAsked, moving];
  const locomotion = (source: ActionSource) => source === 'locomotion';
  if (dashes.length > 0) {
    if (dashes.length > 1) {
      for (const { foot, clip } of dashes) {
        if (!clip.foot) continue;
        entries.push({
          to: ACTION_STATES.dash(foot),
          when: [...onTheMove, { curve: FOOT_CURVE, op: clip.foot > 0 ? '>' : '<', value: 0 }],
          from: locomotion,
        });
      }
    }
    entries.push({ to: ACTION_STATES.dash(dashes[0].foot), when: onTheMove, from: locomotion });
  }
  if (forward) {
    entries.push({
      to: ACTION_STATES.dodgeForward,
      when: onTheMove,
      from: dashes.length > 0 ? acting : anything,
    });
  } else if (dashes.length > 0) {
    entries.push({ to: ACTION_STATES.dash(dashes[0].foot), when: onTheMove, from: acting });
  }
  // Asked together with a dodge or a skill, an attack yields to them. Out of a skill it plays as
  // from the locomotion: how long a skill holds it off is the caller's, as for anything asked.
  // The plunge's landing finishes the plunge: no attack follows it until it ends or something
  // else cuts it short
  const finisher = set.actions?.plunge?.end;
  const segment = (i: number) => [
    asked(ACTION_PARAMS.attack),
    { param: COMBO_PARAM, op: '==', value: i } as const,
  ];
  attacks.forEach(([state], i) => {
    entries.push(
      {
        to: state,
        when: segment(i),
        from: (source) =>
          source === 'locomotion' ||
          source === 'dodge' ||
          (isSkill(source) && source.skill !== finisher),
      },
      {
        to: state,
        when: [...segment(i), { param: COMBO_OPEN_PARAM, op: '==', value: true }],
        from: (source) => source === 'attack',
      },
    );
  });
  return { kinds, combo: attacks, casts, continues, entries };
}

/**
 * Adds the set's modes (LocomotionSet.modes): while a mode is on, every locomotion state gives
 * way to its stand, which goes back to the stand of the set once the mode is off; its dodges
 * are dodges (actionStates) entered before the set's own, back from a stand and forward on the
 * move, and settle into the mode's stand.
 */
function modeStates(
  set: LocomotionSet,
  actions: ActionStates,
  locomotion: readonly string[],
  states: Record<string, AnimNodeDef>,
  transitions: AnimTransitionDef[],
): void {
  const released = { curve: BLOCK_CURVE, op: '<', value: 0.5 } as const;
  for (const mode of set.modes ?? []) {
    const on = { param: MODE_PARAM(mode.id), op: '==', value: true } as const;
    const stand = MODE_STATES.stand(mode.id);
    if (states[stand]) throw new Error(`mode ${mode.id} is named like a state of the set`);
    states[stand] = { kind: 'clip', clip: mode.stand };
    transitions.unshift(
      ...locomotion.map((from) => ({ from, to: stand, when: [on], duration: SETTLE_BLEND })),
    );
    transitions.push({
      from: stand,
      to: 'idle',
      when: [{ ...on, value: false }],
      duration: SETTLE_BLEND,
    });
    for (const way of ['forward', 'back'] as const) {
      const clip = mode.dodge?.[way];
      if (!clip) continue;
      const state = MODE_STATES.dodge(mode.id, way);
      states[state] = { kind: 'clip', clip, loop: false };
      actions.kinds.set(state, 'dodge');
      transitions.push(
        { from: state, to: stand, when: [released], duration: CYCLE_BLEND },
        { from: state, to: stand, exitTime: 1, duration: SETTLE_BLEND },
      );
      actions.entries.unshift({
        to: state,
        when: [
          on,
          { param: ACTION_PARAMS.dodge, op: '==', value: true },
          { param: LOCOMOTION_PARAMS.moving, op: '==', value: way === 'forward' },
        ],
        from: () => true,
      });
    }
  }
}

/**
 * Enters the actions when asked, from the states on the ground each may cut short (see
 * actionStates): out of a dodge or a dash once its clip stops blocking. Before anything else
 * a state there may do.
 */
function actionEntries(
  actions: ActionStates,
  airborne: ReadonlySet<string>,
  states: Record<string, AnimNodeDef>,
  transitions: AnimTransitionDef[],
): void {
  const released = { curve: BLOCK_CURVE, op: '<', value: 0.5 } as const;
  const ground = Object.keys(states).filter((state) => !airborne.has(state));
  const entries: AnimTransitionDef[] = [];
  for (const from of ground) {
    const source = actions.kinds.get(from) ?? 'locomotion';
    for (const { to, when, from: takes } of actions.entries) {
      // Into itself the state would never change, and an ask waits for the state to change
      if (to === from || !takes(source)) continue;
      // An attack or the skill is cut mid-motion; a dodge only once its clip released it
      const cut = source !== 'locomotion' && source !== 'dodge';
      entries.push({
        from,
        to,
        when: [...when, ...(source === 'dodge' ? [released] : [])],
        ...(cut ? { duration: INTERRUPT_BLEND, inertial: true } : { duration: START_BLEND }),
      });
    }
  }
  transitions.unshift(...entries);
}

/**
 * Adds the plunge (the set's `actions.plunge`) to the jump (see locomotionGraph): an attack asked
 * in any of the `airborne` states enters its first part, the parts hand over in turn, and the
 * last plays on until the character is down, where the end skill takes over from whichever
 * part is playing. The last part is the fall's: it follows only while the character is high
 * (LOCOMOTION_PARAMS.high); from lower the part before it holds until the landing. Returns the
 * plunge's states in part order, which are in the air.
 */
function plungeStates(
  set: LocomotionSet,
  actions: ActionStates,
  airborne: ReadonlySet<string>,
  states: Record<string, AnimNodeDef>,
  transitions: AnimTransitionDef[],
): string[] {
  const plunge = set.actions?.plunge;
  if (!plunge) return [];
  const { skill, parts, end } = plunge;
  if (parts.length === 0) throw new Error(`plunge ${skill} plays no clip`);
  const landing = actions.casts[end]?.[0];
  if (!landing) throw new Error(`plunge ${skill} ends in ${end}, which is not a skill of the set`);
  const name = ACTION_STATES.cast(skill);
  if (states[name]) throw new Error(`plunge ${skill} is named like another state`);
  const parted = parts.map((_, k) => ACTION_STATES.part(name, k));
  const first: AnimTransitionDef[] = [];
  parts.forEach((part, k) => {
    const state = parted[k];
    states[state] = {
      kind: 'clip',
      clip: part.clip,
      loop: part.loop ?? false,
      speed: part.speed ?? 1,
    };
    first.push({
      from: state,
      to: landing,
      when: DOWN,
      duration: START_BLEND,
    });
    const next = parts[k + 1];
    if (next) {
      const falling = k + 1 === parts.length - 1;
      transitions.push({
        from: state,
        to: parted[k + 1],
        ...(falling ? { when: [{ param: LOCOMOTION_PARAMS.high, op: '==', value: true }] } : {}),
        exitTime: part.to ?? 1,
        offset: next.from ?? 0,
        duration: next.blend ?? 0,
      });
    }
  });
  const asked = { param: ACTION_PARAMS.attack, op: '==', value: true } as const;
  for (const from of airborne) {
    first.push({ from, to: parted[0], when: [asked], duration: INTERRUPT_BLEND, inertial: true });
  }
  transitions.unshift(...first);
  return parted;
}

/**
 * Adds the turn on the spot's two states and their transitions among themselves and to the
 * stand (see locomotionGraph), and returns their names; none where the set has no turn.
 */
function turnInPlaceStates(
  set: LocomotionSet,
  states: Record<string, AnimNodeDef>,
  transitions: AnimTransitionDef[],
  still: AnimCondition,
): string[] {
  const children = set.turns.map(({ clip, at }) => ({
    at,
    node: { kind: 'clip', clip, loop: false } as const,
  }));
  if (children.length === 0) return [];
  const pair = [
    { state: 'turn_a', angle: TURN_IN_PLACE_PARAMS.angleA, onA: false },
    { state: 'turn_b', angle: TURN_IN_PLACE_PARAMS.angleB, onA: true },
  ];
  for (const [i, { state, angle, onA }] of pair.entries()) {
    states[state] = { kind: 'blend1d', param: angle, children };
    // The stand enters the state the last turn did not play in
    const next = { param: TURN_IN_PLACE_PARAMS.onA, op: '==', value: onA } as const;
    for (const side of [
      { param: TURN_IN_PLACE_PARAMS.face, op: '>', value: TURN_ABOVE },
      { param: TURN_IN_PLACE_PARAMS.face, op: '<', value: -TURN_ABOVE },
    ] as const) {
      transitions.push({
        from: 'idle',
        to: state,
        when: [still, next, side],
        duration: START_BLEND,
      });
    }
    transitions.push(
      {
        from: state,
        to: pair[1 - i].state,
        when: [
          still,
          { param: TURN_IN_PLACE_PARAMS.again, op: '==', value: true },
          { curve: NEW_TURN_CURVE, op: '<', value: 0 },
        ],
        duration: START_BLEND,
      },
      { from: state, to: 'idle', exitTime: STOP_EXIT, duration: SETTLE_BLEND },
    );
  }
  return pair.map(({ state }) => state);
}

/**
 * Adds the jump's states and transitions to the locomotion (see locomotionGraph): into a
 * start from each of the `grounded` states, then fall and landing; into the fall from each of
 * the `locomotion` states (and the landings) once a fall begins without a jump. Returns the
 * states in the air (the starts and falls); none, adding nothing, where the set lacks a start
 * or a landing.
 */
function jumpStates(
  set: LocomotionSet,
  gaitSpeeds: Readonly<Record<LocomotionGait, number>>,
  grounded: readonly string[],
  locomotion: readonly string[],
  stopOf: Readonly<Record<LocomotionGait, string>>,
  states: Record<string, AnimNodeDef>,
  transitions: AnimTransitionDef[],
): string[] {
  const speedOf = (kind: JumpKind) => (kind === 'idle' ? 0 : gaitSpeeds[kind]);
  // Each kind's clips by foot, of the kinds the set has any of
  const kinds = (table: LocomotionSet['jumps']['starts']) =>
    (Object.keys(table) as JumpKind[])
      .map((kind) => ({
        kind,
        clips: FEET.map((foot) => ({ foot, clip: table[kind]?.[foot] })).filter(
          (entry): entry is { foot: LocomotionFoot; clip: FootedClip } => entry.clip !== undefined,
        ),
      }))
      .filter((entry) => entry.clips.length > 0)
      .sort((a, b) => speedOf(a.kind) - speedOf(b.kind));
  const starts = kinds(set.jumps.starts);
  const lands = kinds(set.jumps.lands);
  if (starts.length === 0 || lands.length === 0) return [];

  const jumping = { param: LOCOMOTION_PARAMS.jumping, op: '==', value: true } as const;
  // The speed band each kind takes: nearer its speed than its neighbours'
  const band = (list: readonly { kind: JumpKind }[], i: number): AnimCondition[] => {
    const when: AnimCondition[] = [];
    const [slower, faster] = [list[i - 1], list[i + 1]];
    const speed = speedOf(list[i].kind);
    if (slower) {
      when.push({
        param: LOCOMOTION_PARAMS.speed,
        op: '>=',
        value: (speedOf(slower.kind) + speed) / 2,
      });
    }
    if (faster) {
      when.push({
        param: LOCOMOTION_PARAMS.speed,
        op: '<',
        value: (speed + speedOf(faster.kind)) / 2,
      });
    }
    return when;
  };

  // Landings first: a landing is on the ground, and takes off again as the other states do
  const landings: { kind: JumpKind; foot: LocomotionFoot; state: string }[] = [];
  for (const { kind, clips } of lands) {
    for (const { foot, clip: land } of clips) {
      const state = `land_${kind}_${foot}`;
      states[state] = { kind: 'clip', clip: land.clip, loop: false };
      landings.push({ kind, foot, state });
    }
  }

  // Taking off comes before anything else a state on the ground may do
  const takeoffs: AnimTransitionDef[] = [];
  const airborne: { state: string; foot: LocomotionFoot }[] = [];
  starts.forEach(({ kind, clips }, i) => {
    const when = [jumping, ...band(starts, i)];
    for (const { foot, clip: start } of clips) {
      const state = `jump_${kind}_${foot}`;
      states[state] = { kind: 'clip', clip: start.clip, loop: false };
      airborne.push({ state, foot });
    }
    for (const from of [...grounded, ...landings.map((landing) => landing.state)]) {
      // Off the foot the source stands on, where both feet have a start and the source and
      // starts carry the foot mark; else the first start there is
      if (clips.length > 1) {
        for (const { foot, clip: start } of clips) {
          if (!start.foot) continue;
          takeoffs.push({
            from,
            to: `jump_${kind}_${foot}`,
            when: [...when, { curve: FOOT_CURVE, op: start.foot > 0 ? '>' : '<', value: 0 }],
            duration: START_BLEND,
          });
        }
      }
      takeoffs.push({ from, to: `jump_${kind}_${clips[0].foot}`, when, duration: START_BLEND });
    }
  });
  transitions.unshift(...takeoffs);

  const falls: string[] = [];
  for (const foot of FEET) {
    const fall = set.jumps.falls[foot];
    if (!fall) continue;
    const state = `fall_${foot}`;
    falls.push(state);
    states[state] = { kind: 'clip', clip: fall };
    for (const start of airborne.filter((entry) => entry.foot === foot)) {
      transitions.push({
        from: start.state,
        to: state,
        exitTime: JUMP_EXIT,
        duration: CYCLE_BLEND,
      });
    }
    airborne.push({ state, foot });
  }
  // A fall without a jump drops straight into a fall, off no foot in particular
  const [fall] = falls;
  if (fall) {
    const falling = { param: LOCOMOTION_PARAMS.falling, op: '==', value: true } as const;
    transitions.unshift(
      ...[...locomotion, ...landings.map((landing) => landing.state)].map((from) => ({
        from,
        to: fall,
        when: [falling],
        duration: CYCLE_BLEND,
      })),
    );
  }

  lands.forEach(({ kind, clips }, i) => {
    const when = [...DOWN, ...band(lands, i)];
    // Onto the landing by the foot held up, or the kind's other where it lacks that one
    for (const { state, foot } of airborne) {
      const land = clips.find((entry) => entry.foot === foot) ?? clips[0];
      transitions.push({
        from: state,
        to: `land_${kind}_${land.foot}`,
        when,
        duration: START_BLEND,
      });
    }
  });
  // Once a landing stops blocking it goes on as the cycle does: into the cycle while asked to
  // move, else a landing that runs on stops in its gait, in step, and one from a stand settles
  for (const { kind, state } of landings) {
    const released = { curve: BLOCK_CURVE, op: '<', value: 0.5 } as const;
    transitions.push({
      from: state,
      to: 'move',
      when: [{ param: LOCOMOTION_PARAMS.moving, op: '==', value: true }, released],
      duration: CYCLE_BLEND,
      sync: PHASE_CURVE,
    });
    if (kind !== 'idle') {
      transitions.push({
        from: state,
        to: stopOf[kind],
        when: [{ param: LOCOMOTION_PARAMS.moving, op: '==', value: false }, released],
        duration: CYCLE_BLEND,
        sync: PHASE_CURVE,
      });
    }
    transitions.push({ from: state, to: 'idle', exitTime: STOP_EXIT, duration: SETTLE_BLEND });
  }
  return airborne.map((entry) => entry.state);
}

/**
 * Adds the slowdowns and their transitions (see locomotionGraph): into one from the cycle while
 * the code slows the character from a faster gait down to a slower one asked (LOCOMOTION_PARAMS
 * .slowing, the speed in the faster gait's band), the foot it steps off chosen
 * in step (a select of its clips, entered by phase); out of it into the cycle in step, near its
 * end or once it stops blocking, at once when the faster gait is asked again, or into the slower
 * gait's stop when let go.
 */
function slowdownStates(
  set: LocomotionSet,
  gaitSpeeds: Readonly<Record<LocomotionGait, number>>,
  stopOf: Readonly<Record<LocomotionGait, string>>,
  states: Record<string, AnimNodeDef>,
  transitions: AnimTransitionDef[],
): void {
  const moving = { param: LOCOMOTION_PARAMS.moving, op: '==', value: true } as const;
  const still = { param: LOCOMOTION_PARAMS.moving, op: '==', value: false } as const;
  const released = { curve: BLOCK_CURVE, op: '<', value: 0.5 } as const;
  for (const [from, clips] of Object.entries(set.slowdowns ?? {}) as [SlowGait, string[]][]) {
    if (clips.length === 0) continue;
    const to = GAITS[GAITS.indexOf(from) - 1];
    const state = `slow_${from}`;
    states[state] = {
      kind: 'select',
      children: clips.map((clip) => ({ kind: 'clip', clip, loop: false })),
    };
    const gait = (op: '<' | '>=') =>
      ({ param: LOCOMOTION_PARAMS.gait, op, value: GAIT_MARK[from] }) as const;
    const inStep = { duration: CYCLE_BLEND, sync: PHASE_CURVE } as const;
    transitions.push(
      {
        from: 'move',
        to: state,
        when: [
          moving,
          gait('<'),
          { param: LOCOMOTION_PARAMS.slowing, op: '==', value: true },
          {
            param: LOCOMOTION_PARAMS.speed,
            op: '>=',
            value: (gaitSpeeds[to] + gaitSpeeds[from]) / 2,
          },
        ],
        ...inStep,
      },
      { from: state, to: 'move', when: [moving, gait('>=')], ...inStep },
      { from: state, to: stopOf[to], when: [still], ...inStep },
      { from: state, to: 'move', when: [moving, released], ...inStep },
      { from: state, to: 'move', exitTime: START_EXIT, ...inStep },
    );
  }
}

/**
 * Adds the pivots and their transitions (see locomotionGraph): into one from the cycle, toward
 * the side asked, the kind by the speed band; out of it into the cycle or a stop, in step.
 */
function pivotStates(
  set: LocomotionSet,
  gaitSpeeds: Readonly<Record<LocomotionGait, number>>,
  stopOf: Readonly<Record<LocomotionGait, string>>,
  states: Record<string, AnimNodeDef>,
  transitions: AnimTransitionDef[],
): void {
  const moving = { param: LOCOMOTION_PARAMS.moving, op: '==', value: true } as const;
  const still = { param: LOCOMOTION_PARAMS.moving, op: '==', value: false } as const;
  const released = { curve: BLOCK_CURVE, op: '<', value: 0.5 } as const;
  const runBorder = (gaitSpeeds.walk + gaitSpeeds.run) / 2;
  const kinds = [
    {
      kind: 'walk' as const,
      gaits: ['walk'] as const,
      // Stopping, it still turns about down to a slower pace: the stop sheds speed fast
      stopping: [{ param: LOCOMOTION_PARAMS.speed, op: '>=', value: gaitSpeeds.walk / 4 }] as const,
      band: [
        { param: LOCOMOTION_PARAMS.speed, op: '>=', value: gaitSpeeds.walk / 2 },
        { param: LOCOMOTION_PARAMS.speed, op: '<', value: runBorder },
      ] as const,
    },
    {
      kind: 'sprint' as const,
      gaits: ['run', 'sprint'] as const,
      stopping: [{ param: LOCOMOTION_PARAMS.speed, op: '>=', value: gaitSpeeds.walk }] as const,
      band: [{ param: LOCOMOTION_PARAMS.speed, op: '>=', value: runBorder }] as const,
    },
  ];
  for (const { kind, gaits, band, stopping } of kinds) {
    for (const side of FEET) {
      const pivot = set.pivots[kind]?.[side];
      if (!pivot) continue;
      const state = `pivot_${kind}_${side}`;
      states[state] = { kind: 'clip', clip: pivot, loop: false };
      const away = {
        param: LOCOMOTION_PARAMS.turn,
        op: side === 'l' ? '>' : '<',
        value: (side === 'l' ? 1 : -1) * PIVOT_ABOVE,
      } as const;
      // A key turned the other way lets go of the first before it presses the second: the
      // cycle has begun to stop by then, and the stop turns about as the cycle would. Ahead
      // of the stop's own way back into the cycle
      for (const stop of new Set(gaits.map((gait) => stopOf[gait]))) {
        transitions.unshift({
          from: stop,
          to: state,
          when: [moving, away, ...stopping],
          duration: START_BLEND,
        });
      }
      transitions.push(
        { from: 'move', to: state, when: [moving, away, ...band], duration: START_BLEND },
        {
          from: state,
          to: stopOf[kind],
          when: [still, ...(kind === 'sprint' ? [released] : [])],
          duration: CYCLE_BLEND,
          sync: PHASE_CURVE,
        },
      );
      if (kind === 'walk') {
        transitions.push({
          from: state,
          to: 'move',
          exitTime: WALK_PIVOT_EXIT,
          duration: CYCLE_BLEND,
          sync: PHASE_CURVE,
        });
      } else {
        transitions.push(
          {
            from: state,
            to: 'move',
            when: [moving, released],
            duration: CYCLE_BLEND,
            sync: PHASE_CURVE,
          },
          {
            from: state,
            to: 'move',
            exitTime: START_EXIT,
            duration: CYCLE_BLEND,
            sync: PHASE_CURVE,
          },
        );
      }
    }
  }
}
