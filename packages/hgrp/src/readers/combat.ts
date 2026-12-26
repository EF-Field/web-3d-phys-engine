import type { AttackComboTiming } from '@ecs/components/combat/AttackComboComponent';
import type {
  CombatEvent,
  CombatHook,
  CombatModeDef,
} from '@ecs/components/combat/CombatStatesComponent';
import type { ModeOpening } from '@ecs/components/rendering/ModeModelsComponent';
import {
  type CastCenter,
  type CastEffect,
  type CastWorldEffect,
  type CastHitShape,
  hitVolumes,
  type MoveTier,
} from '@ecs/components/combat/CastEffectsComponent';
import type { SkillDive, SkillMoveWindow } from '@ecs/components/combat/SkillMovesComponent';
import type {
  SkillSignalJump,
  SkillSlotChange,
  SkillSlotsProps,
} from '@ecs/components/combat/SkillSlotsComponent';
import type { ClipSkill, StateSkill } from '@ecs/components/combat/StateSkillsComponent';
import {
  ACTION_STATES,
  type ActionJump,
  type ActionPart,
  type LocomotionMode,
  MODE_PARAM,
  SKILL_KEYS,
  type SkillKey,
} from '@animation/locomotion/graph';
import type {
  HGRPBattle,
  HGRPCondition,
  HGRPHitShape,
  HGRPMode,
  HGRPMontageClip,
  HGRPSearch,
  HGRPSkill,
  HGRPSkillAction,
  HGRPValue,
} from '../formats/battle';
import { Physics } from '@physics';
import { curveOf, keyOf, type Skip, SkillValues } from './context';
import {
  groundSlam,
  HGRP_LANDING,
  HGRP_LAUNCH_SPREAD,
  HGRP_BLOW_OFF_HEIGHT,
  HGRP_MOVE_EFFECTS,
  HGRP_SWEEP,
  moveEffectHooks,
} from './castEffects';
import { HGRP_FIRE_HEAT, type HGRPHitHeat } from '../physique/data';
import { HGRP_ULTIMATE_STATES, type HGRPUltimateState } from './ultimateStates';

// A character's attacks and skills as its skill data gives them (battle.json): every skill its
// attack and skill keys reach — the normal attack list and the branches its combo caches take,
// the skills of the keys, and what the ultimate state (ultimateStates.ts) and the timelines'
// slot changes put on them — with their timing (ComboCacheAction, AllowNextSkillAction, the
// exclusive frame), their animation actions, the windows the caster moves in
// (ReceiveMoveInputAction) and the jumps their listeners take on a signal.

// BattleCommandType: the commands a combo cache and a mode's command mapping map
const COMMANDS: Readonly<Record<string, 'attack' | SkillKey>> = {
  attack: 'attack',
  normalSkill: 'skill',
  comboSkill: 'comboSkill',
  ultimateSkill: 'ultimate',
};
const ATTACK_COMMAND = 'attack';
// ChangeSkillAction's slot names
const SLOT_KEYS: Readonly<Record<string, SkillKey>> = {
  NormalSkill: 'skill',
  ComboSkill: 'comboSkill',
  UltimateSkill: 'ultimate',
};
// AbilitySystem.Event.OnAddedBuff: the event a signal's listener hears
const ON_ADDED_BUFF = 'onAddedBuff';

// The instant skill the ultimate key casts to close the mode its ultimate opened
const ULTIMATE_EXIT = 'ultimate_exit';

type TimelineAction<K extends HGRPSkillAction['kind']> = Extract<HGRPSkillAction, { kind: K }>;

/**
 * What a character's skill data makes of its attacks and keys, before any clip is named: the
 * skills each reaches and how a cast changes them.
 */
export interface HGRPCombatPlan {
  // The attack segments: the normal attack list, the open modes' lists, then the skills the
  // attack command reaches from them that the lists leave out (a branch)
  combo: string[];
  // The attack lists the combo begins with: the normal attack list, then the open modes'
  lists: string[][];
  // The skills each key may cast, with an animation: its own, then those changes and modes put
  // on it
  keys: Partial<Record<SkillKey, string[]>>;
  // Every skill of `combo` and `keys`, and the plunge's end
  skills: string[];
  // The attack asked in the air: the skill that drops the character (not one of `skills`: it
  // plays in the air), how it drops, and the skill it ends in on landing
  // Whether its clips bring the character down (SkillDive.descends) is the clips' to say
  plunge?: { skill: string; dive: Omit<SkillDive, 'descends'>; end: string };
  slots: Omit<SkillSlotsProps, 'keys'>;
  modes: CombatModeDef[];
  // What the casts do on their states and markers: open and close modes, change the keys
  hooks: CombatHook[];
  jumps: ActionJump[];
  moves: Map<string, SkillMoveWindow[]>;
  // The skills each skill's cast lets the player cut it short with before its exclusive time,
  // and when (seconds of the cast)
  allows: Map<string, { start: number; end: number; skills: string[] }[]>;
  // What the plan left out and why
  notes: string[];
}

export interface HGRPCombat extends Omit<HGRPCombatPlan, 'plunge'> {
  // Each skill's parts, by id
  parts: Record<string, ActionPart[]>;
  plunge?: NonNullable<HGRPCombatPlan['plunge']> & { parts: ActionPart[] };
  // The stand and dodges of the modes that have their own (LocomotionSet.modes)
  stances: LocomotionMode[];
  // Each attack segment's chain windows, exclusive time and allow windows, seconds of its
  // timeline
  timing: AttackComboTiming[];
  // The key skills' states that hold the player off, for the seconds of each state's clock
  // until the skill can be interrupted (no movement, attack or other skill is taken before it,
  // but those `allows` lets in; 0 for a state past it, where a held direction cuts it short)
  holds: Record<string, number>;
}

function skillOf(battle: HGRPBattle, id: string): HGRPSkill {
  const skill = battle.skills[id];
  if (!skill) throw new Error(`[hgrp] battle.json has no skill ${id}`);
  return skill;
}

function actionsOf<K extends HGRPSkillAction['kind']>(skill: HGRPSkill, kind: K) {
  return skill.actions.filter((action): action is TimelineAction<K> => action.kind === kind);
}

// The frame from which a cast of the skill that began at frame `from` can be interrupted
// (Skill.canInterrupt): its exclusive time passed, or a MarkCanInterrupt reached, whichever
// comes first
function interruptFrame(skill: HGRPSkill, from = 0): number {
  return Math.min(
    skill.exclusiveFrame,
    ...actionsOf(skill, 'canInterrupt')
      .filter((action) => action.start >= from)
      .map((action) => action.start),
  );
}

// The blackboard key of the asked move direction's angle from the facing, degrees
const MOVE_INPUT_ANGLE = 'move_input_angle';
// The direction a cast is read with: straight ahead, the way the character faces as it attacks
// (a dodge or an attack on the move turns it to the asked direction first)
const CAST_INPUT_ANGLE = 0;

// The jumps a skill's timeline takes at its first frame by the asked move direction (branches
// on MOVE_INPUT_ANGLE): the destination for CAST_INPUT_ANGLE, and every destination one of
// them has. Each destination begins a section of the timeline played on its own.
function openingJumps(skill: HGRPSkill): { dest: number; dests: number[] } | undefined {
  const holds = (condition: HGRPCondition): boolean | undefined => {
    if (condition.kind !== 'compare') return undefined;
    if (keyOf(condition.a) !== MOVE_INPUT_ANGLE || typeof condition.b !== 'number') {
      return undefined;
    }
    const [a, b] = [CAST_INPUT_ANGLE, condition.b];
    switch (condition.compare) {
      case 'lt':
        return a < b;
      case 'le':
        return a <= b;
      case 'gt':
        return a > b;
      case 'ge':
        return a >= b;
      case 'eq':
        return a === b;
      default:
        return undefined;
    }
  };
  const dests: number[] = [];
  // The destination the actions take, collecting every one they may
  const taken = (actions: readonly HGRPSkillAction[]): number | undefined => {
    let dest: number | undefined;
    for (const action of actions) {
      if (action.start !== 0) continue;
      if (action.kind === 'jump' && action.conditions.length === 0) {
        dests.push(action.dest);
        dest ??= action.dest;
      } else if (action.kind === 'branch') {
        const held = action.conditions.map(holds);
        if (held.length === 0 || held.some((h) => h === undefined)) continue;
        const then = taken(action.then);
        const otherwise = taken(action.else);
        dest ??= held.every(Boolean) ? then : otherwise;
      }
    }
    return dest;
  };
  const dest = taken(skill.actions);
  return dest === undefined ? undefined : { dest, dests };
}

// The stretch of a skill's timeline a cast plays, frames [from, to): all of it, or from where it
// jumps at its start (openingJumps) to where the next section begins; and the animation actions
// that start within it, in the order they play
function playedTimeline(battle: HGRPBattle, skill: HGRPSkill) {
  const jumps = openingJumps(skill);
  const from = jumps?.dest ?? 0;
  const to = Math.min(skill.durationFrame, ...(jumps?.dests ?? []).filter((dest) => dest > from));
  const animations = actionsOf(skill, 'animation')
    .filter((action) => action.start >= from && action.start < to)
    .sort((a, b) => a.start - b.start);
  return { from, to, animations };
}

const playedAnimations = (battle: HGRPBattle, skill: HGRPSkill) =>
  playedTimeline(battle, skill).animations;

// A skill's animation actions in the order they play, each one part of the action
function animationsOf(battle: HGRPBattle, id: string): TimelineAction<'animation'>[] {
  const animations = playedAnimations(battle, skillOf(battle, id));
  if (animations.length === 0) throw new Error(`[hgrp] skill ${id} plays no animation`);
  return animations;
}

const animated = (battle: HGRPBattle, id: string) => {
  const skill = battle.skills[id];
  return skill !== undefined && playedAnimations(battle, skill).length > 0;
};

// The clips of montages the export leaves without one, by template and montage: each the clip of
// the character's pool the montage is named for, as long as the skill playing it
const MONTAGE_CLIPS: Readonly<Record<string, Readonly<Record<string, HGRPMontageClip>>>> = {
  chr_0030_zhuangfy: {
    ComboSkillUlt: {
      clip: 'A_actor_zhuangfy_battle_combo_skill_ult',
      folder: 'zhuangfy',
      length: 197 / 30,
      humanoid: true,
      loop: false,
    },
  },
};

// What each of a skill's animation actions plays: the single clip of its montage (undefined
// for a sequence montage), and the clip seconds it plays — the next action takes over where it
// starts, the last plays to its end or that of the stretch the cast plays
function playedParts(battle: HGRPBattle, id: string) {
  const skill = skillOf(battle, id);
  const animations = animationsOf(battle, id);
  const { to: end } = playedTimeline(battle, skill);
  return animations.map((action, k) => {
    const montage = battle.montages[action.montage];
    if (!montage) throw new Error(`[hgrp] skill ${id}: no montage ${action.montage}`);
    const clip =
      montage.kind === 'clip'
        ? (montage.clips.main ?? MONTAGE_CLIPS[battle.templateId]?.[action.montage])
        : undefined;
    const next = animations[k + 1];
    const until = next ? next.start : Math.min(action.end, end);
    const played = ((until - action.start) / skill.frameRate) * action.playbackSpeed;
    return { clip, action, from: action.startTime, to: action.startTime + played, until };
  });
}

const bundleSkillOf = (battle: HGRPBattle, key: SkillKey): string | undefined =>
  battle.bundle[key] ?? undefined;

// The skills the character holds: its bundle's attacks and active and passive skills, and what
// its modes' attack lists and command mappings give. battle.json also carries skills that combo
// caches and allow windows only name: another character's, left in timelines copied from that
// character's, whose montages are that character's Animator's (`missingMontages`). The
// character never casts them, and a mode copied along with them maps commands to them too.
function heldSkills(battle: HGRPBattle): Set<string> {
  const own = (id: string) =>
    (battle.skills[id] ? actionsOf(battle.skills[id], 'animation') : []).every(
      ({ montage }) => battle.montages[montage],
    );
  const mapped = battle.modes.flatMap((mode) => [
    ...(mode.attacks ?? []),
    ...(mode.commands ?? []).map(({ skill }) => skill),
  ]);
  return new Set([...battle.bundle.held, ...mapped.filter(own)]);
}

// A mode as the combat modes take it: the skill a fresh attack plays (its command mapping's,
// else the first of its attack list) and the keys its command mapping maps
function modeOf(mode: HGRPMode): CombatModeDef {
  const def: CombatModeDef = {
    id: mode.id,
    layer: mode.layer,
    ...(mode.locomotion ? { locomotion: MODE_PARAM(mode.id) } : {}),
  };
  const keys: Partial<Record<SkillKey, string>> = {};
  for (const { command, skill } of mode.commands ?? []) {
    const what = COMMANDS[command];
    if (what === 'attack') def.attack = skill;
    else if (what) keys[what] = skill;
  }
  if (!def.attack && mode.attacks && mode.attacks.length > 0) def.attack = mode.attacks[0];
  return Object.keys(keys).length > 0 ? { ...def, keys } : def;
}

// `def` with what the ultimate's table adds to it: keys it maps beyond its own mapping
function withTable(def: CombatModeDef, state: HGRPUltimateState | undefined): CombatModeDef {
  const keys = state?.mode?.id === def.id ? state.mode.keys : undefined;
  return keys ? { ...def, keys: { ...def.keys, ...keys } } : def;
}

// The attacks of a mode in the order its attack command plays them: the one it starts with, then
// its attack list on from there
function modeAttackList(def: CombatModeDef, mode: HGRPMode): string[] {
  return [...new Set([...(def.attack ? [def.attack] : []), ...(mode.attacks ?? [])])];
}

/**
 * The plan of a character's attacks and keys from `battle`, with the state its ultimate leaves
 * (HGRP_ULTIMATE_STATES; `state` stands in for the table's entry).
 */
export function hgrpCombatPlan(
  battle: HGRPBattle,
  state: HGRPUltimateState | undefined = HGRP_ULTIMATE_STATES[battle.templateId],
  swing?: HGRPSwingSpeed,
): HGRPCombatPlan {
  const notes: string[] = [];
  const list = battle.bundle.attacks;
  if (list.length === 0) throw new Error('[hgrp] battle.json has no normal attacks');
  const ultimate = bundleSkillOf(battle, 'ultimate');

  const modes: CombatModeDef[] = [];
  const hooks: CombatHook[] = [];
  const attackLists: string[][] = [list];

  // A mode an endless buff switches is opened and closed where the character's timelines create
  // and finish the buff; the table's length for it is a cap
  const held = heldSkills(battle);
  for (const [buff, { modes: ids, endless }] of Object.entries(battle.modeBuffs)) {
    // A buff of its own length is the table's to time (its length is the creating cast's)
    if (!endless) continue;
    for (const id of ids) {
      const mode = battle.modes.find((m) => m.id === id);
      if (!mode || modes.some((def) => def.id === id)) continue;
      const events = buffEvents(battle, held, buff);
      if (events.creates.length === 0) continue;
      const def = withTable(modeOf(mode), state);
      modes.push(def);
      const cap = state?.mode?.id === id ? state.mode.seconds : undefined;
      hooks.push(
        ...events.creates.map(({ skill, at }) => ({
          on: marker(skill, at),
          action: {
            kind: 'openMode' as const,
            mode: id,
            lifetime:
              cap === undefined
                ? { kind: 'endless' as const }
                : { kind: 'seconds' as const, seconds: cap },
          },
        })),
        ...events.finishes.map(({ skill, at }) => ({
          on: marker(skill, at),
          action: { kind: 'closeMode' as const, mode: id },
        })),
      );
      attackLists.push(modeAttackList(def, mode));
    }
  }

  // The mode the table gives the ultimate, for the table's length: opened where a timeline of
  // the character creates a buff switching it (zhuangfy's ult_base, created as the
  // transformation begins), else as the ultimate begins (its buff is created elsewhere: a
  // spawned entity, a passive)
  if (state?.mode && !modes.some((def) => def.id === state.mode!.id)) {
    const mode = battle.modes.find((m) => m.id === state.mode!.id);
    if (!mode) notes.push(`no mode ${state.mode.id}`);
    else if (state.mode.seconds === undefined || !ultimate) {
      notes.push(`mode ${mode.id} has no known length: not opened`);
    } else {
      const def = withTable(modeOf(mode), state);
      modes.push(def);
      const creates = Object.entries(battle.modeBuffs)
        .filter(([, buff]) => buff.modes.includes(def.id))
        .flatMap(([buff]) => buffEvents(battle, held, buff).creates);
      const on: CombatEvent[] =
        creates.length > 0
          ? creates.map(({ skill, at }) => marker(skill, at))
          : [{ kind: 'enter', state: 'cast', id: ultimate }];
      for (const event of on) {
        hooks.push({
          on: event,
          action: {
            kind: 'openMode',
            mode: def.id,
            lifetime: { kind: 'seconds', seconds: state.mode.seconds },
          },
        });
      }
      attackLists.push(modeAttackList(def, mode));
    }
  }

  // A buff stopping the table's mode's clock, for the length of the action creating it
  const paused =
    state?.mode && modes.some((def) => def.id === state.mode!.id) ? state.mode : undefined;
  for (const buff of paused?.pausedBy ?? []) {
    for (const { skill, at, seconds } of buffEvents(battle, held, buff).creates) {
      hooks.push({
        on: marker(skill, at),
        action: { kind: 'pauseMode', mode: paused!.id, lifetime: { kind: 'seconds', seconds } },
      });
    }
  }

  // The keys' skills, and the changes casts make to them, to a closure: a skill a change
  // puts on a key makes changes of its own
  const keys = Object.fromEntries(SKILL_KEYS.map((key) => [key, [] as string[]])) as Record<
    SkillKey,
    string[]
  >;
  const base: Partial<Record<SkillKey, string>> = {};
  const signalSkills = new Set(Object.keys(state?.signals ?? {}));
  const reach = (key: SkillKey, id: string) => {
    if (keys[key].includes(id) || signalSkills.has(id)) return;
    if (!battle.skills[id]) return void notes.push(`${key} skill ${id} is not in the skill data`);
    if (!animated(battle, id)) return void notes.push(`${key} skill ${id} plays nothing`);
    keys[key].push(id);
  };
  for (const key of SKILL_KEYS) {
    const id = bundleSkillOf(battle, key);
    if (id) {
      base[key] = id;
      reach(key, id);
    }
  }
  for (const def of modes)
    for (const [key, id] of Object.entries(def.keys ?? {})) reach(key as SkillKey, id);
  if (ultimate && state?.mode && modes.some((def) => def.id === state.mode!.id)) {
    const { exit } = state.mode;
    if (exit) reach('ultimate', exit);
    hooks.push(...modeExit(battle, state.mode, ultimate));
  }
  if (ultimate) {
    for (const { key, skill, seconds } of state?.keys ?? []) {
      const length = new SkillValues(skillOf(battle, ultimate)).entry(seconds.blackboard);
      if (length === undefined) {
        notes.push(`${ultimate} has no blackboard ${seconds.blackboard}: ${key} not changed`);
        continue;
      }
      hooks.push({
        on: { kind: 'enter', state: 'cast', id: ultimate },
        action: {
          kind: 'changeKey',
          change: { key, skill, lifetime: { kind: 'seconds', seconds: length } },
        },
      });
      reach(key, skill);
    }
  }
  const visited = new Set<string>();
  const visit = (id: string) => {
    if (visited.has(id) || !battle.skills[id]) return;
    visited.add(id);
    const skill = battle.skills[id];
    for (const change of actionsOf(skill, 'changeSkill')) {
      const key = SLOT_KEYS[change.slot];
      const read = slotChange(skill, change, key);
      if (typeof read === 'string') {
        notes.push(`${id}: ${read}`);
        continue;
      }
      hooks.push({ on: marker(id, read.at), action: { kind: 'changeKey', change: read.change } });
      reach(key, change.skill);
    }
  };
  for (let size = -1; size !== visited.size;) {
    size = visited.size;
    for (const key of SKILL_KEYS) for (const id of [...keys[key]]) visit(id);
  }

  // The attack segments: the lists, then the branches their combo caches take to skills the
  // character holds
  const combo: string[] = [];
  for (const id of attackLists.flat()) {
    if (combo.includes(id)) continue;
    if (!animated(battle, id)) notes.push(`attack ${id} is not in the skill data or plays nothing`);
    else combo.push(id);
  }
  for (let i = 0; i < combo.length; i++) {
    for (const cache of actionsOf(skillOf(battle, combo[i]), 'comboCache')) {
      for (const mapping of cache.mappings) {
        if (
          mapping.command === ATTACK_COMMAND &&
          held.has(mapping.skill) &&
          !combo.includes(mapping.skill) &&
          animated(battle, mapping.skill)
        ) {
          combo.push(mapping.skill);
        }
      }
    }
  }

  const plunge = plungeOf(battle, notes);
  const skills = [
    ...new Set([
      ...combo,
      ...SKILL_KEYS.flatMap((key) => keys[key]),
      ...(plunge ? [plunge.end] : []),
    ]),
  ];
  for (const id of skills) visit(id);

  // The jumps the skills' listeners take on a signal, the windows they move in and the skills
  // they allow
  const jumps: ActionJump[] = [];
  const signals = new Map<string, SkillSignalJump[]>();
  const moves = new Map<string, SkillMoveWindow[]>();
  const allows = new Map<string, { start: number; end: number; skills: string[] }[]>();
  for (const id of skills) {
    const skill = skillOf(battle, id);
    const seconds = (frame: number) => frame / skill.frameRate;
    for (const listen of actionsOf(skill, 'listen')) {
      for (const signal of signalSkills) {
        const jump = signalJump(battle, id, listen, state!.signals![signal]);
        if (!jump) continue;
        jumps.push(jump);
        const ending = channelEnd(skill, id, keys, listen, signal);
        if (ending) hooks.push(ending);
        signals.set(id, [
          ...(signals.get(id) ?? []),
          {
            on: signal,
            start: seconds(listen.start),
            end: seconds(listen.end),
            jump: jumps.length,
          },
        ]);
      }
    }
    for (const action of actionsOf(skill, 'receiveMoveInput')) {
      const window = moveWindow(skill, action);
      if (typeof window === 'string') notes.push(`${id}: ${window}`);
      else moves.set(id, [...(moves.get(id) ?? []), window]);
    }
    const allowed = actionsOf(skill, 'allowNext').map((allow) => ({
      start: seconds(allow.start),
      end: seconds(allow.end),
      skills: allow.skills,
    }));
    if (allowed.length > 0) allows.set(id, allowed);
  }
  hooks.push(...castHooks(battle, attackLists, keys, plunge, notes, swing));

  return {
    combo,
    keys: Object.fromEntries(
      SKILL_KEYS.flatMap((key) => (keys[key].length ? [[key, keys[key]]] : [])),
    ),
    skills,
    ...(plunge ? { plunge } : {}),
    slots: { base, signals },
    modes,
    hooks,
    lists: attackLists,
    jumps,
    moves,
    allows,
    notes,
  };
}

// The ultimate key ending the mode `ultimate` opened, while it is on: it casts the mode's exit
// skill, which closes the mode as it begins unless its timeline does so itself, or, without one,
// a signal that closes it. A mode another skill opened leaves the key to the ultimate
function modeExit(
  battle: HGRPBattle,
  { id, exit }: NonNullable<HGRPUltimateState['mode']>,
  ultimate: string,
): CombatHook[] {
  const change: CombatHook = {
    on: { kind: 'enter', state: 'mode', id, cause: ultimate },
    action: {
      kind: 'changeKey',
      change: { key: 'ultimate', skill: exit ?? ULTIMATE_EXIT, lifetime: { kind: 'owner' } },
    },
  };
  const close = { kind: 'closeMode', mode: id } as const;
  if (!exit) return [change, { on: { kind: 'signal', skill: ULTIMATE_EXIT }, action: close }];
  const closes = Object.entries(battle.modeBuffs).some(
    ([buff, { modes }]) =>
      modes.includes(id) && buffEvents(battle, new Set([exit]), buff).finishes.length > 0,
  );
  return closes
    ? [change]
    : [change, { on: { kind: 'enter', state: 'cast', id: exit }, action: close }];
}

function marker(skill: string, at: number): CombatEvent {
  return { kind: 'marker', skill, at };
}

// The weight of the moves of each key: a skill's sweeps are a skill's, an ultimate's an
// ultimate's
const KEY_TIERS: Readonly<Record<SkillKey, MoveTier>> = {
  skill: 'skill',
  comboSkill: 'skill',
  ultimate: 'ultimate',
};

// What the moves do to the world around by their momentum: every hit of an attack or of a key's
// skill (bladeSwings) is a sweep of the blade over the swing it lands in, as heavy as its move , and the plunging
// attack's landing is a blast of the caster's fall. The plunging attack sweeps the blade all the
// way down and over the swing of its landing's hits: the data hits only as it lands, the blade
// coming down through all it falls past. A hit that throws its targets up throws
// what lies in its volumes (launches), and a hit that burns lays heat in its (fireHits), as
// hot as its move's tier. Every search of a hit box of those skills
// opens its volumes as a hit area for its frames (hitAreas). What else a move does is written
// (HGRP_MOVE_EFFECTS): its slams are then those written, and one whose rows are all it does
// neither sweeps nor launches
function castHooks(
  battle: HGRPBattle,
  attacks: readonly string[][],
  keys: Readonly<Record<SkillKey, string[]>>,
  plunge: { skill: string; end: string } | undefined,
  notes: string[],
  swing: HGRPSwingSpeed | undefined,
): CombatHook[] {
  const landing = plunge?.end;
  const hook = (id: string, effect: CastEffect, from: number, to: number): CombatHook => {
    const { frameRate } = skillOf(battle, id);
    return {
      on: marker(id, from / frameRate),
      action: { kind: 'effect', effect, lifetime: { kind: 'window', until: to / frameRate } },
    };
  };
  const sweeps = attacks.flat().flatMap((id) => {
    const skill = battle.skills[id];
    if (!skill || id === landing) return [];
    return bladeSwings(battle, id, skill, swing).map(({ hit, start, end }) =>
      hook(id, aimed(skill, HGRP_SWEEP, hit), start, end),
    );
  });
  const keySweeps = (Object.keys(keys) as SkillKey[]).flatMap((key) =>
    keys[key].flatMap((id) => {
      const skill = battle.skills[id];
      if (!skill || id === landing || HGRP_MOVE_EFFECTS[id]?.only) return [];
      const sweep: CastEffect = { ...HGRP_SWEEP, tier: KEY_TIERS[key] };
      return bladeSwings(battle, id, skill, swing).map(({ hit, start, end }) =>
        hook(id, aimed(skill, sweep, hit), start, end),
      );
    }),
  );
  const fall = plunge && battle.skills[plunge.skill];
  const falls = fall ? [hook(plunge.skill, HGRP_SWEEP, 0, fall.durationFrame)] : [];
  const lands = landing && battle.skills[landing];
  const landingSweeps = lands
    ? bladeSwings(battle, landing, lands, swing).map(({ start, end }) =>
        hook(landing, HGRP_SWEEP, start, end),
      )
    : [];
  const landed =
    landing && battle.skills[landing]
      ? actionsOf(battle.skills[landing], 'damage').map((hit) =>
          hook(landing, HGRP_LANDING, hit.start, hit.end),
        )
      : [];
  const areas = [...attacks.flat(), ...Object.values(keys).flat()].flatMap((id) => {
    const skill = battle.skills[id];
    return skill ? hitAreas(skill).map((area) => hook(id, area.effect, area.start, area.end)) : [];
  });
  // Each move's tier; a skill reached both ways is its key's
  const tiers = new Map<string, MoveTier>([
    ...attacks.flat().map((id): [string, MoveTier] => [id, 'attack']),
    ...(Object.keys(keys) as SkillKey[]).flatMap((key) =>
      keys[key].map((id): [string, MoveTier] => [id, KEY_TIERS[key]]),
    ),
  ]);
  // A slam is weighed against the plunging attack's landing: without one it has no measure
  const plungeEnergy = landing && battle.skills[landing]?.blackboard[SLAM_ENERGY_KEY]?.value;
  const slams = [...tiers.keys()].flatMap((id) => {
    const skill = battle.skills[id];
    if (!skill || id === landing || !plungeEnergy || HGRP_MOVE_EFFECTS[id]) return [];
    return groundSlams(battle, skill, plungeEnergy).map((slam) =>
      hook(id, slam.effect, slam.start, slam.end),
    );
  });
  const launchers = new Set([...attacks.flat(), ...Object.values(keys).flat()]);
  if (landing) launchers.add(landing);
  const launched = [...launchers].flatMap((id) => {
    const skill = battle.skills[id];
    if (!skill || HGRP_MOVE_EFFECTS[id]?.only) return [];
    return launches(id, skill, notes).map((launch) =>
      hook(id, launch.effect, launch.start, launch.end),
    );
  });
  // A hit burns by its damage's type, whatever move it is of: an attack's as a skill's
  const burns = damageTypeOf(battle) === FIRE;
  const heated = [...tiers].flatMap(([id, tier]) => {
    const skill = battle.skills[id];
    if (!skill) return [];
    return fireHits(battle, id, skill, HGRP_FIRE_HEAT[tier], burns, notes).map((heat) =>
      hook(id, heat.effect, heat.start, heat.end),
    );
  });
  return [
    ...sweeps,
    ...keySweeps,
    ...falls,
    ...landingSweeps,
    ...landed,
    ...areas,
    ...slams,
    ...launched,
    ...heated,
    ...moveEffectHooks(battle, tiers.keys()),
  ];
}

// The volumes of a hit box search on the caster's root: all of them when every one is placed
// there (or on the search's center where that is the caster), none otherwise
function searchVolumes(search: TimelineAction<'findTarget'>): CastHitShape[] {
  if (search.search.finder.kind !== 'hitBox') return [];
  const onCaster = slamCenter(search.search.center) === 'caster';
  const placed = search.search.finder.shapes.every(
    (shape) => shape.positionMount === 'None' && (shape.positionRef === 0 || onCaster),
  );
  if (!placed) return [];
  return search.search.finder.shapes.flatMap((shape) => {
    const area = hitShapeOf(shape);
    return area ? [{ ...area, known: true }] : [];
  });
}

// The volumes a hit at `frame` lands in, on the caster's root: those of the last hit box search
// to start by then (of the targets `key` when given)
function placedVolumes(
  actions: readonly HGRPSkillAction[],
  frame: number,
  key?: string,
): CastHitShape[] {
  const search = actions
    .filter(
      (found): found is TimelineAction<'findTarget'> =>
        found.kind === 'findTarget' &&
        (key === undefined || found.key === key) &&
        found.search.finder.kind === 'hitBox' &&
        found.start <= frame,
    )
    .at(-1);
  return search ? searchVolumes(search) : [];
}

// The damage type that burns
const FIRE = 'fire';

// The damage type of a character: the one most of the damage its skills deal is of
function damageTypeOf(battle: HGRPBattle): string | undefined {
  const counts = new Map<string, number>();
  for (const skill of Object.values(battle.skills)) {
    for (const action of flatActions(skill.actions)) {
      if (action.kind !== 'damage') continue;
      for (const type of action.types) counts.set(type, (counts.get(type) ?? 0) + 1);
    }
  }
  let most: string | undefined;
  for (const [type, count] of counts) {
    if (most === undefined || count > counts.get(most)!) most = type;
  }
  return most;
}

// The hits of a timeline that burn, each with the volumes it lands in: a hit is a run of damage
// actions and hit box searches touching one another (as bladeHits'). It burns when a damage of
// it is fire; a hit the timeline states no damage for (one the hit box deals) burns when its
// character's damage does (`burns`). Its volumes are those its own searches place, or those
// of the last search before it; a burning hit with none placed has `shapes` empty.
function burningHits(
  timeline: readonly HGRPSkillAction[],
  burns: boolean,
): { start: number; end: number; shapes: CastHitShape[] }[] {
  const actions = flatActions(timeline);
  const parts = actions
    .filter(
      (action): action is TimelineAction<'damage'> | TimelineAction<'findTarget'> =>
        action.kind === 'damage' ||
        (action.kind === 'findTarget' && action.search.finder.kind === 'hitBox'),
    )
    .sort((a, b) => a.start - b.start);
  const hits: { start: number; end: number; parts: typeof parts }[] = [];
  for (const part of parts) {
    const last = hits[hits.length - 1];
    if (last && part.start <= last.end) {
      last.end = Math.max(last.end, part.end);
      last.parts.push(part);
    } else hits.push({ start: part.start, end: part.end, parts: [part] });
  }
  return hits.flatMap((hit) => {
    const damages = hit.parts.filter((part) => part.kind === 'damage');
    const fire = damages.length > 0 ? damages.some((damage) => damage.types.includes(FIRE)) : burns;
    if (!fire) return [];
    const searched = hit.parts.flatMap((part) =>
      part.kind === 'findTarget' ? searchVolumes(part) : [],
    );
    const shapes = searched.length > 0 ? searched : placedVolumes(actions, hit.start);
    // A hit searching the same volume frame after frame lands in it once
    const distinct = new Map(shapes.map((shape) => [JSON.stringify(shape), shape]));
    return [{ start: hit.start, end: hit.end, shapes: [...distinct.values()] }];
  });
}

// A skill's fire: each hit of it that burns (burningHits) lays `heat` in the volumes it lands
// in about the caster, and each of an ability entity it spawns in those about that entity. A
// burning hit with no volume placed is noted, not dealt.
function fireHits(
  battle: HGRPBattle,
  id: string,
  skill: HGRPSkill,
  heat: HGRPHitHeat,
  burns: boolean,
  notes: string[],
): { effect: CastEffect; start: number; end: number }[] {
  const own = burningHits(skill.actions, burns).map((hit) => ({
    ...hit,
    center: 'caster' as const,
  }));
  const spawned = flatActions(skill.actions).flatMap((spawn) => {
    if (spawn.kind !== 'spawn' || !spawn.skill) return [];
    const child = battle.skills[spawn.skill];
    if (!child) return [];
    const frame = (childFrame: number) =>
      spawn.start + (childFrame / child.frameRate) * skill.frameRate;
    return burningHits(child.actions, burns).map((hit) => ({
      start: frame(hit.start),
      end: frame(hit.end),
      shapes: hit.shapes,
      center: 'spawned' as const,
    }));
  });
  return [...own, ...spawned].flatMap(({ start, end, shapes, center }) => {
    if (shapes.length === 0) {
      notes.push(`${id} burns at frame ${start} in volumes it cannot place`);
      return [];
    }
    const effect: CastEffect = {
      kind: 'lay',
      center,
      effect: { kind: 'heat', region: hitVolumes(shapes), ...heat },
    };
    return [{ effect, start, end }];
  });
}

// s within which the throws of a move are one hit's: the target takes the last, not their sum
const ONE_THROW = 0.1;

type Throw = Extract<CastWorldEffect, { kind: 'impulse' }>['velocity'];

// The velocity a hit's reaction throws its targets at, m/s in the caster's frame or away from it:
// `airborne` and `launchUpward` up to their height against gravity alone; `blowOff` and `crush`
// to land their distance off, up to their height or, with none of their own,
// HGRP_BLOW_OFF_HEIGHT
function throwOf(
  action: HGRPSkillAction,
  values: SkillValues,
): { velocity: Throw; ballistic: boolean } | 'unknown' | undefined {
  const g = Physics.const.GRAVITY;
  switch (action.kind) {
    case 'airborne':
    case 'launchUpward': {
      const height = values.of(action.height);
      if (!(height !== undefined && height > 0)) return undefined;
      return { velocity: [0, Math.sqrt(2 * g * height), 0], ballistic: true };
    }
    case 'blowOff':
    case 'crush': {
      const distance = values.of(action.distance);
      if (!(distance !== undefined && distance > 0)) return undefined;
      const height = (action.height !== null && values.of(action.height)) || HGRP_BLOW_OFF_HEIGHT;
      const [, up, along] = Physics.Motion.lob([0, 0, 0], [0, 0, distance], height, g);
      const { type, between, invert } = action.direction;
      const turn = invert ? -1 : 1;
      if (between) return 'unknown';
      if (type === 'sourceForward' || type === 'ownerForward') {
        return { velocity: [0, up, along * turn], ballistic: true };
      }
      if (type === 'sourceToTarget' || type === 'ownerToTarget') {
        return { velocity: { away: along * turn, up }, ballistic: true };
      }
      return 'unknown';
    }
    case 'pushBack': {
      const distance = values.of(action.distance);
      const duration = values.of(action.duration);
      if (!(distance && duration)) return undefined;
      if (action.from.kind !== 'source' && action.from.kind !== 'owner') return 'unknown';
      const speed = distance / duration;
      if (action.direction === 'sourceForward') {
        return { velocity: [0, 0, speed], ballistic: false };
      }
      if (action.direction === 'sourceToTarget') {
        return { velocity: { away: speed, up: 0 }, ballistic: false };
      }
      return 'unknown';
    }
    default:
      return undefined;
  }
}

// A skill's throws: each hit that throws, blows off or pushes its targets (throwOf) does so to
// what lies in the hit volumes its targets were found in. The volumes are those of the last hit
// box search to keep its targets before the throw (any targets, for a hit on the one it found),
// on the caster's root (CastHitShape `known`), or on the search's center where that is the
// caster; a throw with a volume or a direction the data does not place is noted, not dealt.
function launches(
  id: string,
  skill: HGRPSkill,
  notes: string[],
): { effect: CastEffect; start: number; end: number }[] {
  const values = new SkillValues(skill);
  const actions = flatActions(skill.actions);
  const thrown = actions.flatMap((action) => {
    const given = throwOf(action, values);
    if (!given || !('target' in action)) return [];
    const { target } = action;
    if (action.kind === 'airborne' && target.kind !== 'context') return [];
    const key = target.kind === 'context' ? target.key : undefined;
    const shapes = placedVolumes(actions, action.start, key);
    if (given === 'unknown' || shapes.length === 0) {
      const what = given === 'unknown' ? 'in a direction' : 'from volumes';
      notes.push(`${id} throws at frame ${action.start} ${what} it cannot place`);
      return [];
    }
    const effect: CastEffect = {
      kind: 'lay',
      center: 'caster',
      effect: { kind: 'impulse', region: hitVolumes(shapes), spread: HGRP_LAUNCH_SPREAD, ...given },
    };
    return [{ effect, start: action.start, end: action.end }];
  });
  thrown.sort((a, b) => a.start - b.start);
  return thrown.filter(({ start }, i) => {
    const next = thrown[i + 1];
    return !next || (next.start - start) / skill.frameRate >= ONE_THROW;
  });
}

// The blackboard key of a skill's energy coefficient (its damage multiplier): how much harder
// than a plain move it hits, which a slam of it hits the ground by, as many times harder than the
// plunging attack's landing as its coefficient is the landing's; a skill without one hits as hard
// as the landing
const SLAM_ENERGY_KEY = 'atk_scale';

// A skill's hits on the ground: by definition (ours, on trial), each hit (DamageAction) about a
// center on the ground, when it lands. A center is on the ground when a search puts it there
// (centerToGround), or it is a point a search on the ground kept: a search ahead of the hit (an
// ultimate's, during its show) only aims where it will land. A hit is the skill's own, selected
// by a search starting with it, or the first of an ability entity it spawns on such a point (one
// that deals the hit from there, as a bolt of lightning). It hits once, as hard as the energy
// coefficient of the skill dealing it over the plunging attack landing's (`plunge`).
function groundSlams(
  battle: HGRPBattle,
  skill: HGRPSkill,
  plunge: number,
): { effect: CastEffect; start: number; end: number }[] {
  const energy = (of: HGRPSkill) => (of.blackboard[SLAM_ENERGY_KEY]?.value ?? plunge) / plunge;
  const actions = flatActions(skill.actions);
  const searches = actions.filter(
    (action): action is TimelineAction<'findTarget'> => action.kind === 'findTarget',
  );
  const grounded = new Set(searches.filter((s) => s.search.centerToGround).map((s) => s.key));
  const onGround = (center: HGRPSearch['center'], toGround = false) =>
    toGround || (center.kind === 'context' && grounded.has(center.key));
  // A hit that throws its targets up (airborne at its frame) lifts them off the ground: no slam
  const launching = new Set(
    actions.flatMap((action) => (action.kind === 'airborne' ? [action.start] : [])),
  );
  const own = actions.flatMap((hit) =>
    hit.kind !== 'damage' || launching.has(hit.start)
      ? []
      : searches.flatMap(({ search, start }) =>
          start === hit.start && onGround(search.center, search.centerToGround)
            ? [{ center: search.center, slam: energy(skill), start: hit.start, end: hit.end }]
            : [],
        ),
  );
  const spawned = actions.flatMap((spawn) => {
    if (spawn.kind !== 'spawn' || !spawn.skill || spawn.at.kind === 'search') return [];
    const child = battle.skills[spawn.skill];
    if (!child || !onGround(spawn.at)) return [];
    const [hit] = flatActions(child.actions).filter((action) => action.kind === 'damage');
    if (!hit) return [];
    const frame = (childFrame: number) =>
      spawn.start + (childFrame / child.frameRate) * skill.frameRate;
    const slam = child.blackboard[SLAM_ENERGY_KEY] ? energy(child) : energy(skill);
    return [{ center: spawn.at, slam, start: frame(hit.start), end: frame(hit.end) }];
  });
  // Hits of one moment about the same center (a branch's alternatives, its several targets) are
  // one hit on the ground
  const seen = new Set<string>();
  return [...own, ...spawned].flatMap(({ center: at, slam, start, end }) => {
    const center = slamCenter(at);
    const key = `${start} ${JSON.stringify(center)}`;
    if (!center || !(slam > 0) || seen.has(key)) return [];
    seen.add(key);
    return [{ effect: groundSlam(center, slam), start, end }];
  });
}

// A timeline's actions with those of its branches, in order
function flatActions(actions: readonly HGRPSkillAction[]): HGRPSkillAction[] {
  return actions.flatMap((action) =>
    action.kind === 'branch'
      ? [action, ...flatActions(action.then), ...flatActions(action.else ?? [])]
      : [action],
  );
}

function slamCenter(center: HGRPSearch['center']): CastCenter | undefined {
  switch (center.kind) {
    case 'source':
    case 'owner':
    case 'mainCharacter':
      return 'caster';
    case 'context':
      return { context: center.key };
    default:
      return undefined;
  }
}

// A sweep aimed the way the hit volumes on the caster's root searched in its frames reach from
// the caster, flat: where the move's data says its hits land. A sweep whose frames search none
// has no aim
function aimed(
  skill: HGRPSkill,
  sweep: Extract<CastEffect, { kind: 'sweep' }>,
  hit: { start: number; end: number },
): Extract<CastEffect, { kind: 'sweep' }> {
  let x = 0;
  let z = 0;
  for (const area of hitAreas(skill)) {
    if (area.end < hit.start || area.start > hit.end || area.effect.kind !== 'hitArea') continue;
    for (const shape of area.effect.shapes) {
      if (!shape.known) continue;
      x += shape.offset[0];
      z += shape.offset[2];
    }
  }
  const length = Math.hypot(x, z);
  return length > 0 ? { ...sweep, aim: [x / length, 0, z / length] } : sweep;
}

// The hit boxes a skill's timeline searches, each search's volumes over its frames, and those of
// its auras that strike about the caster. A volume sized by a value of the skill's blackboard is
// left out: what it holds is the cast's
function hitAreas(skill: HGRPSkill): { effect: CastEffect; start: number; end: number }[] {
  return skill.actions.flatMap((action) => {
    const volumes =
      action.kind === 'findTarget' && action.search.finder.kind === 'hitBox'
        ? action.search.finder.shapes
        : action.kind === 'aura' && strikes(action) && action.root.kind === 'owner'
          ? [action.shape]
          : [];
    const shapes = volumes.flatMap((shape) => {
      const area = hitShapeOf(shape);
      return area ? [area] : [];
    });
    if (shapes.length === 0) return [];
    const effect: CastEffect = { kind: 'hitArea', shapes };
    return [{ effect, start: action.start, end: action.end }];
  });
}

/** A volume of a hit box in the engine's terms; undefined for one sized by a value of the cast's. */
export function hitShapeOf(shape: HGRPHitShape): CastHitShape | undefined {
  const value = (v: HGRPValue) => (typeof v === 'number' ? v : undefined);
  const known = shape.positionRef === 0 && shape.positionMount === 'None';
  const offset = shape.offset;
  const rotation = shape.rotation;
  const place = { known, offset, rotation };
  switch (shape.kind) {
    case 'box': {
      const [x, y, z] = shape.size.map(value);
      if (x === undefined || y === undefined || z === undefined) return undefined;
      return { ...place, shape: 'box', size: [x, y, z] };
    }
    case 'cylinder': {
      const radius = value(shape.radius);
      const inner = value(shape.innerRadius);
      const height = value(shape.height);
      const angle = shape.angle === null ? null : value(shape.angle);
      if (radius === undefined || inner === undefined || height === undefined) return undefined;
      if (angle === undefined) return undefined;
      return { ...place, shape: 'cylinder', radius, inner, height, angle: angle ?? undefined };
    }
    case 'sphere': {
      const radius = value(shape.radius);
      return radius === undefined ? undefined : { ...place, shape: 'sphere', radius };
    }
  }
}

// s a blade's swing goes on past the frames it hits in (ours: the data times its hits, not the
// swing that lands them)
const FOLLOW_THROUGH = 0.2;

/**
 * How fast a clip moves the hands that strike, at a time of it (seconds of the clip): any measure
 * of speed, since only where it falls to a low and rises again is read (HGRP readers take it
 * from the caller, who holds the clips).
 */
export type HGRPSwingSpeed = (clip: HGRPMontageClip, time: number) => number | undefined;

// Of the fastest the hands go between a hit's neighbours, how fast they go in the swing that lands
// it: the frames at least this fast are the swing's, the rest its wind-up and follow-through
const SWING_SHARE = 0.5;

// The swings of a skill's blade, frames: each of its hits (bladeHits) with all of the swing that
// lands it. With the speed the skill's clips swing the hands at (`swing`), that swing is the
// burst of the hands going fast nearest the hit (swingAround), which the data's hit frame may
// trail by a frame or two. Without, it runs from where the swing before it ended (the played
// timeline's start for the first) to FOLLOW_THROUGH past it. Either way no further than the
// swings before and after it allow. The data's hits are a frame or none long, a moment of a
// swing the clip draws over many: the blade sweeps whatever it passes through, and
// MotionEffectSystem keeps a sweep to the frames its blade is swinging fast
function bladeSwings(
  battle: HGRPBattle,
  id: string,
  skill: HGRPSkill,
  swing: HGRPSwingSpeed | undefined,
): { start: number; end: number; hit: { start: number; end: number } }[] {
  const { from, to } = playedTimeline(battle, skill);
  const hits = bladeHits(skill).filter((hit) => hit.end >= from && hit.start < to);
  const follow = FOLLOW_THROUGH * skill.frameRate;
  const speed = swing && swingSpeeds(battle, id, skill, swing, from, to);
  const swings: { start: number; end: number; hit: { start: number; end: number } }[] = [];
  hits.forEach((hit, k) => {
    const earliest = swings.length > 0 ? swings[swings.length - 1].end : from;
    const latest = k + 1 < hits.length ? hits[k + 1].start : to;
    const around = speed && swingAround(speed, hit, earliest, latest, from, follow);
    const start = around ? around.start : earliest;
    const end = around ? around.end : Math.min(latest, hit.end + follow);
    swings.push({ hit, start, end: Math.max(start, end) });
  });
  return swings;
}

// The swing landing `hit` in the hands' speed (indexed from `from`), between `earliest` and
// `latest`: the frames at least SWING_SHARE of the fastest there, in runs a frame apart at most;
// of those runs, the ones the hit falls in, else the nearest; widened down the speed on either
// side to where it stops falling (the wind-up, the follow-through), by `follow` frames at most,
// and over the hit itself
function swingAround(
  speed: readonly number[],
  hit: { start: number; end: number },
  earliest: number,
  latest: number,
  from: number,
  follow: number,
): { start: number; end: number } | undefined {
  const lo = Math.max(0, earliest - from);
  const hi = Math.min(speed.length - 1, latest - from);
  if (hi <= lo) return undefined;
  let fastest = 0;
  for (let i = lo; i <= hi; i++) fastest = Math.max(fastest, speed[i]);
  if (!(fastest > 0)) return undefined;
  const runs: { start: number; end: number }[] = [];
  for (let i = lo; i <= hi; i++) {
    if (speed[i] < SWING_SHARE * fastest) continue;
    const last = runs[runs.length - 1];
    if (last && i - last.end <= 2) last.end = i;
    else runs.push({ start: i, end: i });
  }
  const [a, b] = [hit.start - from, hit.end - from];
  const gap = (run: { start: number; end: number }) => Math.max(0, run.start - b, a - run.end);
  const nearest = Math.min(...runs.map(gap));
  const landing = runs.filter((run) => gap(run) === nearest);
  const fast = {
    start: Math.min(...landing.map((run) => run.start)),
    end: Math.max(...landing.map((run) => run.end)),
  };
  let { start, end } = fast;
  while (start > lo && fast.start - start < follow && speed[start - 1] < speed[start]) start--;
  while (end < hi && end - fast.end < follow && speed[end + 1] < speed[end]) end++;
  return { start: from + Math.min(start, a), end: from + Math.max(end, b) };
}

// The hands' speed at each frame of a skill's played timeline from `from` (index 0) to `to`, as
// its parts play their clips; undefined where a part's clip gives none, or when a frame has none
function swingSpeeds(
  battle: HGRPBattle,
  id: string,
  skill: HGRPSkill,
  swing: HGRPSwingSpeed,
  from: number,
  to: number,
): number[] | undefined {
  const parts = playedParts(battle, id);
  const speeds: number[] = [];
  for (let frame = from; frame <= to; frame++) {
    const part =
      parts.find(({ action, until }) => frame >= action.start && frame < until) ??
      parts[parts.length - 1];
    if (!part?.clip) return undefined;
    const time =
      part.from + ((frame - part.action.start) / skill.frameRate) * part.action.playbackSpeed;
    const value = swing(part.clip, Math.min(time, part.clip.length));
    if (value === undefined || !Number.isFinite(value)) return undefined;
    speeds.push(value);
  }
  return speeds;
}

// Whether an aura strikes what it reaches
const strikes = (action: HGRPSkillAction) =>
  action.kind === 'aura' && action.actions.some((inner) => inner.kind === 'damage');

// The frames a skill's blade hits in: its damage actions, the searches of its weapon's hit
// box (a move whose hits the hit box deals has no damage action of its own) and the auras that
// strike (a dash, hitting all it passes), runs of them touching one another one window
function bladeHits(skill: HGRPSkill): { start: number; end: number }[] {
  const windows = skill.actions
    .filter(
      (action) =>
        action.kind === 'damage' ||
        strikes(action) ||
        (action.kind === 'findTarget' && action.search.finder.kind === 'hitBox'),
    )
    .map(({ start, end }) => ({ start, end }))
    .sort((a, b) => a.start - b.start);
  const merged: { start: number; end: number }[] = [];
  for (const window of windows) {
    const last = merged[merged.length - 1];
    if (last && window.start <= last.end) last.end = Math.max(last.end, window.end);
    else merged.push({ ...window });
  }
  return merged;
}

// Where the timelines of the skills the character holds create `buff` and finish it, seconds of
// each. A create under a branch that only asks whether the caster is without the buff counts:
// with the buff on, the mode it switches is on all the same. Any other branch the cook could
// not decide is left out.
function buffEvents(battle: HGRPBattle, held: ReadonlySet<string>, buff: string) {
  // A create's `seconds`: the length of the action creating the buff
  const creates: { skill: string; at: number; seconds: number }[] = [];
  const finishes: { skill: string; at: number }[] = [];
  for (const id of held) {
    const skill = battle.skills[id];
    if (!skill) continue;
    const at = (frame: number, end = frame) => ({
      skill: id,
      at: frame / skill.frameRate,
      seconds: (end - frame) / skill.frameRate,
    });
    for (const action of skill.actions) {
      if (action.kind === 'createBuff' && action.buffs.includes(buff))
        creates.push(at(action.start, action.end));
      if (action.kind === 'finishBuff' && action.buffs.includes(buff))
        finishes.push(at(action.start));
      if (action.kind === 'branch' && asksWithout(action.conditions, buff)) {
        for (const inner of action.then) {
          if (inner.kind === 'createBuff' && inner.buffs.includes(buff))
            creates.push(at(inner.start, inner.end));
        }
      }
    }
  }
  return { creates, finishes };
}

// Whether `conditions` ask only that the caster holds no stack of `buff`
function asksWithout(conditions: readonly HGRPCondition[], buff: string) {
  if (conditions.length !== 1) return false;
  const [condition] = conditions;
  return (
    condition.kind === 'buffStack' &&
    condition.buffs.length === 1 &&
    condition.buffs[0] === buff &&
    condition.tags.length === 0 &&
    condition.compare === 'eq' &&
    condition.value === 0
  );
}

// The plunge: the bundle's plunging attack start and end skills, both animated. Its clips carry
// the character down where they bring it down, and it falls straight once its start is over
// where they do not, at the plunging attack's own speed where its settings override the fall
function plungeOf(battle: HGRPBattle, notes: string[]): HGRPCombatPlan['plunge'] {
  const { plunge } = battle.bundle;
  if (!plunge) return undefined;
  const { start: skill, end, startDuration, speed } = plunge;
  if (!animated(battle, skill) || !animated(battle, end)) {
    notes.push(`plunge ${skill} → ${end} is not in the skill data or plays nothing`);
    return undefined;
  }
  return { skill, end, dive: { start: startDuration, ...(speed === null ? {} : { speed }) } };
}

// A ChangeSkillAction as a key change and the cast seconds it is made at, or why it cannot be
// had
function slotChange(
  skill: HGRPSkill,
  change: TimelineAction<'changeSkill'>,
  key: SkillKey | undefined,
): { at: number; change: SkillSlotChange } | string {
  if (!key) return `a change of slot ${change.slot}`;
  const at = change.start / skill.frameRate;
  const revertTo = change.revertTo ?? undefined;
  switch (change.lifeTime) {
    case 'infinite':
      return { at, change: { key, skill: change.skill, lifetime: { kind: 'permanent' } } };
    case 'finishByAction':
      return {
        at,
        change: {
          key,
          skill: change.skill,
          lifetime: { kind: 'window', until: change.end / skill.frameRate },
          revertTo,
        },
      };
    case 'specificTime': {
      const seconds = new SkillValues(skill).of(change.duration);
      if (seconds === undefined) return 'a slot change lasting a value set at run time';
      return {
        at,
        change: { key, skill: change.skill, lifetime: { kind: 'seconds', seconds }, revertTo },
      };
    }
  }
}

// A channel's end on its own key (ChannelingCastingAction, whose data the export leaves out):
// while a listener of skill `id` waits for `signal` to jump to its end, and the cast lets the
// signal in, the key that cast `id` casts the signal — pressed again, it ends the channel —
// beside any other key the timeline itself puts the signal on (liino's ultimate: the skill key)
function channelEnd(
  skill: HGRPSkill,
  id: string,
  keys: Readonly<Record<SkillKey, readonly string[]>>,
  listen: TimelineAction<'listen'>,
  signal: string,
): CombatHook | undefined {
  const lets = actionsOf(skill, 'allowNext').some(
    (allow) =>
      allow.skills.includes(signal) && allow.start <= listen.start && listen.start < allow.end,
  );
  const key = SKILL_KEYS.find((k) => keys[k].includes(id));
  if (!lets || !key) return undefined;
  return {
    on: marker(id, listen.start / skill.frameRate),
    action: {
      kind: 'changeKey',
      change: {
        key,
        skill: signal,
        lifetime: { kind: 'window', until: listen.end / skill.frameRate },
      },
    },
  };
}

// The jump `listen` takes in skill `id` when one of `buffs` is added: a listener on that
// event, checking for one of them, jumping forward unconditionally into a part the skill plays
function signalJump(
  battle: HGRPBattle,
  id: string,
  listen: TimelineAction<'listen'>,
  buffs: readonly string[],
): ActionJump | undefined {
  const skill = skillOf(battle, id);
  for (const listener of listen.listeners) {
    if (listener.event !== ON_ADDED_BUFF) continue;
    const checked = listener.conditions.flatMap((condition) => buffIdsOf(condition));
    if (!checked.some((buff) => buffs.includes(buff))) continue;
    const jump = listener.actions.find(
      (action): action is TimelineAction<'jump'> =>
        action.kind === 'jump' && action.conditions.length === 0,
    );
    if (!jump) continue;
    const parts = playedParts(battle, id);
    const to = parts.findIndex(
      ({ action, until }) => action.start <= jump.dest && jump.dest < until,
    );
    const part = parts[to];
    if (!part?.clip) return undefined;
    const from = parts.flatMap(({ action, until }, k) =>
      k < to && action.start < listen.end && until > listen.start ? [k] : [],
    );
    const clipTime =
      part.from + ((jump.dest - part.action.start) / skill.frameRate) * part.action.playbackSpeed;
    return { skill: id, from, to, at: clipTime / part.clip.length };
  }
  return undefined;
}

// The buff ids a buff check names
function buffIdsOf(condition: HGRPCondition): string[] {
  return condition.kind === 'buffStack' || condition.kind === 'buffInContext'
    ? condition.buffs
    : [];
}

// A move input window as a move window, or why it cannot be had
function moveWindow(
  skill: HGRPSkill,
  action: TimelineAction<'receiveMoveInput'>,
): SkillMoveWindow | Skip {
  // Such a window steers the clips' own travel rather than moving the caster beside it
  if (action.withRootMotion) return 'a move combined with the clips’ travel';
  const values = new SkillValues(skill);
  const duration = values.of(action.duration);
  const scale = values.of(action.speedScale);
  if (duration === undefined || scale === undefined)
    return 'a move lasting a value set at run time';
  let speed: (share: number) => number;
  if (action.speed.kind === 'fixed') {
    const fixed = values.of(action.speed.value);
    if (fixed === undefined) return 'a move at a speed set at run time';
    speed = () => fixed * scale;
  } else if (action.speed.kind === 'curve') {
    const curve = curveOf(action.speed.curve, 'move speed');
    if (typeof curve === 'string') return curve;
    speed = (share) => curve(share) * scale;
  } else return `a move at speed type ${action.speed.type}`;
  let turnSpeed: number | undefined;
  if (action.turnSpeed !== null) {
    const degrees = values.of(action.turnSpeed);
    if (degrees === undefined) return 'a move turning at a rate set at run time';
    turnSpeed = (degrees * Math.PI) / 180;
  }
  return {
    start: action.start / skill.frameRate,
    end: action.end / skill.frameRate,
    duration,
    speed,
    faceMove: action.faceMove,
    ...(turnSpeed !== undefined ? { turnSpeed } : {}),
  };
}

/**
 * The combat moves of a character with `battle`'s skill data; `clipName` names a montage's
 * clip in the character's clip pool. With `swing`, the speed its clips move its hands at, each
 * blade's sweep keeps to the swing it lands its hit with (bladeSwings).
 */
export function hgrpCombat(
  battle: HGRPBattle,
  clipName: (clip: HGRPMontageClip) => string,
  state?: HGRPUltimateState,
  swing?: HGRPSwingSpeed,
): HGRPCombat {
  const plan = hgrpCombatPlan(battle, state ?? HGRP_ULTIMATE_STATES[battle.templateId], swing);

  const partsOf = (id: string): ActionPart[] =>
    playedParts(battle, id).map(({ clip, action, from, to }, k) => {
      if (!clip)
        throw new Error(`[hgrp] skill ${id}: montage ${action.montage} is not a single clip`);
      return {
        clip: clipName(clip),
        from: from / clip.length,
        to: to / clip.length,
        speed: action.playbackSpeed,
        loop: clip.loop,
        ...(k > 0 ? { blend: action.blendDuration } : {}),
      };
    });

  // A segment's clock starts where its cast enters the timeline (playedTimeline): its windows
  // are those of the stretch it plays, from there
  const timingOf = (id: string): AttackComboTiming => {
    const skill = skillOf(battle, id);
    const { from, to } = playedTimeline(battle, skill);
    const seconds = (frame: number) => (frame - from) / skill.frameRate;
    const played = (action: HGRPSkillAction) => action.start >= from && action.start < to;
    const window = (action: HGRPSkillAction) => ({
      start: seconds(action.start),
      end: seconds(action.end),
    });
    const segment = (skillId: string) => plan.combo.indexOf(skillId);
    const chains = actionsOf(skill, 'comboCache')
      .filter(played)
      .flatMap((cache) =>
        cache.mappings
          .filter((mapping) => mapping.command === ATTACK_COMMAND)
          .map((mapping) => ({ ...window(cache), next: segment(mapping.skill) }))
          .filter((chain) => chain.next >= 0),
      );
    // A skill of an attack list that caches no attack of its own goes on to the list's next
    // skill on the next attack, however long after: the list counts attacks
    if (chains.length === 0) {
      const list = plan.lists.find((skills) => skills.includes(id));
      const next = list ? segment(list[list.indexOf(id) + 1] ?? '') : -1;
      if (next >= 0) chains.push({ start: 0, end: Infinity, next });
    }
    return {
      chains,
      exclusive: seconds(interruptFrame(skill, from)),
      allows: actionsOf(skill, 'allowNext')
        .filter(played)
        .flatMap((allow) => {
          const next = allow.skills.map(segment).filter((index) => index >= 0);
          return next.length > 0 ? [{ ...window(allow), next }] : [];
        }),
    };
  };

  const holds: Record<string, number> = {};
  for (const id of SKILL_KEYS.flatMap((key) => plan.keys[key] ?? [])) {
    const skill = skillOf(battle, id);
    const until = interruptFrame(skill, playedTimeline(battle, skill).from);
    const name = ACTION_STATES.cast(id);
    animationsOf(battle, id).forEach((action, k) => {
      holds[ACTION_STATES.part(name, k)] = Math.max(0, (until - action.start) / skill.frameRate);
    });
    for (const jump of plan.jumps) {
      if (jump.skill !== id) continue;
      const action = animationsOf(battle, id)[jump.to];
      holds[ACTION_STATES.jumped(name, jump.to)] = Math.max(
        0,
        (until - action.start) / skill.frameRate,
      );
    }
  }

  const stances = plan.modes.flatMap((def): LocomotionMode[] => {
    const own = battle.modes.find((mode) => mode.id === def.id)?.locomotion;
    if (!def.locomotion || !own) return [];
    const { f, b } = own.dashes;
    const dodge = {
      ...(f ? { forward: clipName(f) } : {}),
      ...(b ? { back: clipName(b) } : {}),
    };
    return [{ id: def.id, stand: clipName(own.stand), dodge }];
  });

  const { plunge, ...rest } = plan;
  return {
    ...rest,
    stances,
    parts: Object.fromEntries(plan.skills.map((id) => [id, partsOf(id)])),
    ...(plunge ? { plunge: { ...plunge, parts: partsOf(plunge.skill) } } : {}),
    timing: plan.combo.map(timingOf),
    holds,
  };
}

/**
 * The skill each attack and skill state of the control mode's graph casts (hgrpCombat's
 * skills and the plunge, one state per part, and the parts its jumps enter), with where on the skill's
 * timeline the state begins.
 */
export function hgrpCombatCasts(battle: HGRPBattle): Record<string, StateSkill> {
  const plan = hgrpCombatPlan(battle);
  const casts: Record<string, StateSkill> = {};
  for (const skill of [...plan.skills, ...(plan.plunge ? [plan.plunge.skill] : [])]) {
    const { frameRate } = skillOf(battle, skill);
    const cast = ACTION_STATES.cast(skill);
    // A cast that jumps at its start (playedTimeline) passes over the timeline before
    const jumped = playedTimeline(battle, skillOf(battle, skill)).from > 0;
    playedParts(battle, skill).forEach(({ action, from }, k) => {
      casts[ACTION_STATES.part(cast, k)] = {
        skill,
        cast,
        // A later part's state is entered at its clip's start (its transition's offset), and
        // its clock counts from the clip's: the timeline is at the action's start there
        offset: action.start / frameRate - (k > 0 ? from / action.playbackSpeed : 0),
        ...(jumped && k === 0 ? { jumped } : {}),
      };
    });
  }
  for (const jump of plan.jumps) {
    const skill = skillOf(battle, jump.skill);
    const cast = ACTION_STATES.cast(jump.skill);
    const { action, from } = playedParts(battle, jump.skill)[jump.to];
    // Entered where the jump lands in the clip, its clock counting from the clip's start
    casts[ACTION_STATES.jumped(cast, jump.to)] = {
      skill: jump.skill,
      cast,
      offset: action.start / skill.frameRate - from / action.playbackSpeed,
      jumped: true,
    };
  }
  return casts;
}

/**
 * Where the character's skills open its modes, by skill in the order of their timelines: the
 * plan's openings on a cast (hgrpCombatPlan).
 */
export function hgrpModeOpenings(battle: HGRPBattle): Map<string, ModeOpening[]> {
  const openings = new Map<string, ModeOpening[]>();
  for (const { on, action } of hgrpCombatPlan(battle).hooks) {
    if (action.kind !== 'openMode') continue;
    let opening: { skill: string; at: number };
    if (on.kind === 'marker') opening = on;
    else if (on.kind === 'enter' && on.state === 'cast') opening = { skill: on.id, at: 0 };
    else continue;
    const { skill, at } = opening;
    openings.set(skill, [...(openings.get(skill) ?? []), { mode: action.mode, at }]);
  }
  for (const list of openings.values()) list.sort((a, b) => a.at - b.at);
  return openings;
}

/**
 * The skill parts each clip of the character's pool plays, for the clip played by hand: every
 * held skill's animation actions whose montage is a single clip the pool holds (`clipName` names
 * it, undefined for one it does not), in the order of the skills'
 * importance (the attack segments, the keys' skills, then every other skill), so a clip
 * two skills share casts the first.
 */
export function hgrpClipCasts(
  battle: HGRPBattle,
  clipName: (clip: HGRPMontageClip) => string | undefined,
): Record<string, ClipSkill[]> {
  const order = [...new Set([...hgrpCombatPlan(battle).skills, ...heldSkills(battle)])];
  const casts: Record<string, ClipSkill[]> = {};
  for (const id of order) {
    const skill = battle.skills[id];
    if (!skill || playedAnimations(battle, skill).length === 0) continue;
    for (const { clip, action, from, to } of playedParts(battle, id)) {
      const name = clip && clipName(clip);
      if (!name) continue;
      (casts[name] ??= []).push({
        skill: id,
        from,
        to,
        offset: action.start / skill.frameRate,
        speed: action.playbackSpeed,
      });
    }
  }
  return casts;
}
