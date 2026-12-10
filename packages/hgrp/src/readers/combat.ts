import type { AttackComboTiming } from '@ecs/components/combat/AttackComboComponent';
import type {
  CombatEvent,
  CombatHook,
  CombatModeDef,
} from '@ecs/components/combat/CombatStatesComponent';
import type { StrikeCenter, StrikeEffect } from '@ecs/components/combat/PropStrikesComponent';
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
import {
  HGRP_BUFF_INFINITY,
  type HGRPBattle,
  type HGRPBlackboardEntry,
  type HGRPBlackboardValue,
  type HGRPMode,
  type HGRPMontageClip,
  type HGRPSkill,
  type HGRPSkillAction,
} from '../formats/battle';
import { type UnityAnimationCurve, unityCurve } from '../formats/curve';
import { HGRPEnums } from './effectActions';
import {
  HGRP_ATTACK_SWEEP,
  HGRP_LANDING_BLAST,
  HGRP_PROP_STRIKES,
  hgrpImpactBlast,
} from './propStrikes';
import { HGRP_ULTIMATE_STATES, type HGRPUltimateState } from './ultimateStates';

// A character's attacks and skills as its skill data gives them (battle.json): every skill its
// attack and skill keys reach — the normal attack list and the branches its combo caches take,
// the skills of the keys, and what the ultimate state (ultimateStates.ts) and the timelines'
// slot changes put on them — with their timing (ComboCacheAction, AllowNextSkillAction, the
// exclusive frame), their animation actions, the windows the caster moves in
// (ReceiveMoveInputAction) and the jumps their listeners take on a signal.

// BattleCommandType: the commands a combo cache and a mode's command mapping map
const COMMANDS: Readonly<Record<number, 'attack' | SkillKey>> = {
  0: 'attack',
  3: 'skill',
  4: 'comboSkill',
  5: 'ultimate',
};
const ATTACK_COMMAND = 0;
// ChangeSkillAction's slot names
const SLOT_KEYS: Readonly<Record<string, SkillKey>> = {
  NormalSkill: 'skill',
  ComboSkill: 'comboSkill',
  UltimateSkill: 'ultimate',
};
const BUNDLE_KEYS: Readonly<Record<SkillKey, string>> = {
  skill: 'normalSkillId',
  ultimate: 'ultimateSkillId',
  comboSkill: 'comboSkillId',
};
// AbilitySystem.Event.OnAddedBuff: the event a signal's listener hears
const ON_ADDED_BUFF = 9;
// ReceiveMoveInputAction speed types
const FIXED_SPEED = 0;
const SPEED_CURVE = 1;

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
  plunge?: { skill: string; dive: SkillDive; end: string };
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
function openingJumps(
  battle: HGRPBattle,
  skill: HGRPSkill,
): { dest: number; dests: number[] } | undefined {
  const enums = new HGRPEnums(battle);
  const holds = (condition: { type: string } & Record<string, unknown>): boolean | undefined => {
    if (condition.type !== 'CompareFloat+Data') return undefined;
    const { valueA, valueB, compare } = condition as unknown as {
      valueA: { useBlackboardKey: boolean; blackboardKey: string };
      valueB: { useBlackboardKey: boolean; value: number };
      compare: number;
    };
    if (!valueA.useBlackboardKey || valueA.blackboardKey !== MOVE_INPUT_ANGLE) return undefined;
    if (valueB.useBlackboardKey) return undefined;
    const [a, b] = [CAST_INPUT_ANGLE, valueB.value];
    switch (enums.nameOf('CompareType', compare)) {
      case 'LT':
        return a < b;
      case 'LE':
        return a <= b;
      case 'GT':
        return a > b;
      case 'GE':
        return a >= b;
      case 'Equals':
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
  const jumps = openingJumps(battle, skill);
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
    const clip = montage.kind === 'clip' ? montage.clips.main : undefined;
    const next = animations[k + 1];
    const until = next ? next.start : Math.min(action.end, end);
    const played = ((until - action.start) / skill.frameRate) * action.playbackSpeed;
    return { clip, action, from: action.startTime, to: action.startTime + played, until };
  });
}

const bundleSkillOf = (battle: HGRPBattle, key: SkillKey): string | undefined => {
  const id = battle.bundle[BUNDLE_KEYS[key]];
  return typeof id === 'string' && id ? id : undefined;
};

// The skills the character holds: its bundle's attacks and active and passive skills, and what
// its modes' attack lists and command mappings give. battle.json also carries skills that combo
// caches and allow windows only name: another character's, left in timelines copied from that
// character's, whose montages are that character's Animator's (`missingMontages`). The
// character never casts them.
function heldSkills(battle: HGRPBattle): Set<string> {
  const ids = (['allNormalAttackId', 'allActiveSkillId', 'allPassiveSkillId'] as const).flatMap(
    (field) => {
      const list = battle.bundle[field];
      return Array.isArray(list) ? list.map(String) : [];
    },
  );
  for (const mode of battle.modes) {
    if (mode.overrideNormalAttackList) ids.push(...mode.normalAttackList);
    if (mode.overrideCmdMapping) ids.push(...mode.cmdMapping._valueData);
  }
  return new Set(ids);
}

// A number of an action, or the skill's blackboard entry it names; undefined for one set at
// run time
function valueOf(skill: HGRPSkill, value: HGRPBlackboardValue): number | undefined {
  if (!value.useBlackboardKey) return value.value;
  return blackboardOf(skill, value.blackboardKey);
}

function blackboardOf(skill: HGRPSkill, key: string): number | undefined {
  const entries = (skill.blackboard ?? []) as HGRPBlackboardEntry[];
  const entry = entries.find((e) => e.key === key);
  return entry && !entry.isDynamic ? entry.valueDouble : undefined;
}

// A mode as the combat modes take it: the skill a fresh attack plays (its command mapping's,
// else the first of its attack list) and the keys its command mapping maps
function modeOf(mode: HGRPMode): CombatModeDef {
  const def: CombatModeDef = {
    id: mode.modeId,
    layer: mode.modeLayer,
    ...(mode.locomotion ? { locomotion: MODE_PARAM(mode.modeId) } : {}),
  };
  const keys: Partial<Record<SkillKey, string>> = {};
  if (mode.overrideCmdMapping) {
    mode.cmdMapping._keyData.forEach((command, i) => {
      const what = COMMANDS[command];
      const skill = mode.cmdMapping._valueData[i];
      if (what === 'attack') def.attack = skill;
      else if (what) keys[what] = skill;
    });
  }
  if (!def.attack && mode.overrideNormalAttackList && mode.normalAttackList.length > 0) {
    def.attack = mode.normalAttackList[0];
  }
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
  const list = mode.overrideNormalAttackList ? mode.normalAttackList : [];
  return [...new Set([...(def.attack ? [def.attack] : []), ...list])];
}

/**
 * The plan of a character's attacks and keys from `battle`, with the state its ultimate leaves
 * (HGRP_ULTIMATE_STATES; `state` stands in for the table's entry).
 */
export function hgrpCombatPlan(
  battle: HGRPBattle,
  state: HGRPUltimateState | undefined = HGRP_ULTIMATE_STATES[battle.templateId],
): HGRPCombatPlan {
  const notes: string[] = [];
  const list = battle.bundle.normalAttackList;
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error('[hgrp] battle.json has no normalAttackList');
  }
  const ultimate = bundleSkillOf(battle, 'ultimate');

  const modes: CombatModeDef[] = [];
  const hooks: CombatHook[] = [];
  const attackLists: string[][] = [list.map(String)];

  // A mode an endless buff switches is opened and closed where the character's timelines create
  // and finish the buff; the table's length for it is a cap
  const held = heldSkills(battle);
  for (const [buff, { modes: ids, lifeType }] of Object.entries(battle.modeBuffs)) {
    // A buff of its own length is the table's to time (its length is the creating cast's)
    if (lifeType !== HGRP_BUFF_INFINITY) continue;
    for (const id of ids) {
      const mode = battle.modes.find((m) => m.modeId === id);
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
    const mode = battle.modes.find((m) => m.modeId === state.mode!.id);
    if (!mode) notes.push(`no mode ${state.mode.id}`);
    else if (state.mode.seconds === undefined || !ultimate) {
      notes.push(`mode ${mode.modeId} has no known length: not opened`);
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
  if (ultimate) {
    for (const { key, skill, seconds } of state?.keys ?? []) {
      const length = blackboardOf(skillOf(battle, ultimate), seconds.blackboard);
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
          mapping.cmdType === ATTACK_COMMAND &&
          held.has(mapping.skillId) &&
          !combo.includes(mapping.skillId) &&
          animated(battle, mapping.skillId)
        ) {
          combo.push(mapping.skillId);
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
  hooks.push(...strikeHooks(battle, base, attackLists, plunge?.end, notes));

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

function marker(skill: string, at: number): CombatEvent {
  return { kind: 'marker', skill, at };
}

// The strikes the skills deal to the loose props: the attacks' sweeps (HGRP_ATTACK_SWEEP), the
// blast of the plunging attack's landing (HGRP_LANDING_BLAST) and what the skills on the keys do
// (HGRP_PROP_STRIKES), each at every hit of the skill's timeline, for as long as the hit lasts
// The blackboard entry a skill's area of effect reads its radius from (metres)
const REACH_KEY = 'radius';

function strikeHooks(
  battle: HGRPBattle,
  base: Partial<Record<SkillKey, string>>,
  attacks: readonly string[][],
  landing: string | undefined,
  notes: string[],
): CombatHook[] {
  const rules = HGRP_PROP_STRIKES[battle.templateId] ?? {};
  const effects = new Map<string, StrikeEffect>(
    attacks.flat().map((id) => [id, HGRP_ATTACK_SWEEP]),
  );
  if (landing) effects.set(landing, HGRP_LANDING_BLAST);
  for (const key of SKILL_KEYS) {
    const rule = rules[key];
    const id = base[key];
    if (!rule || !id) continue;
    if (rule.kind === 'blast') {
      effects.set(id, rule);
      continue;
    }
    // The entry's authored value: a reach the run time widens (a potential's bonus) starts there
    const radius = ((skillOf(battle, id).blackboard ?? []) as HGRPBlackboardEntry[]).find(
      (entry) => entry.key === rule.radius.blackboard,
    )?.valueDouble;
    if (radius === undefined) {
      notes.push(`${id} has no blackboard ${rule.radius.blackboard}: it strikes no props`);
      continue;
    }
    effects.set(id, { ...rule, radius });
  }
  const strike = (id: string, effect: StrikeEffect, from: number, to: number): CombatHook => {
    const { frameRate } = skillOf(battle, id);
    return {
      on: marker(id, from / frameRate),
      action: { kind: 'strike', effect, lifetime: { kind: 'window', until: to / frameRate } },
    };
  };
  const hits = [...effects].flatMap(([id, effect]) => {
    const skill = battle.skills[id];
    if (!skill) return [];
    return actionsOf(skill, 'damage').map((hit) => strike(id, effect, hit.start, hit.end));
  });
  // Every impact of the character's moves blasts as hard as it shakes the camera, out to the
  // skill's reach (its blackboard radius, the landing's without one). The landing blasts already
  const moves = new Set([...attacks.flat(), ...Object.values(base)]);
  if (landing) moves.delete(landing);
  const impacts = [...moves].flatMap((id) => {
    const skill = battle.skills[id];
    if (!skill) return [];
    const reach =
      ((skill.blackboard ?? []) as HGRPBlackboardEntry[]).find((entry) => entry.key === REACH_KEY)
        ?.valueDouble ?? HGRP_LANDING_BLAST.reach;
    return actionsOf(skill, 'cameraImpulse').flatMap((impact) => {
      const center = impactCenter(battle, skill, impact.start);
      if (typeof center === 'string' && center !== 'caster') {
        notes.push(`${id} hits at frame ${impact.start} around its ${center}: it blasts no props`);
        return [];
      }
      return [
        strike(id, hgrpImpactBlast(impact.amplitude, reach, center), impact.start, impact.end),
      ];
    });
  });
  return [...hits, ...impacts];
}

// Where an impact at `frame` of a skill lands: the center of the selector of the hit it shakes
// for (the DamageAction whose frames hold it, and the FindTargetAction starting with it) — the
// caster, or a point the cast keeps under a context name (where the skill lands). An impact that
// shakes for no hit is the caster's own. The name of a center the props cannot stand on is
// returned as it is.
function impactCenter(battle: HGRPBattle, skill: HGRPSkill, frame: number): StrikeCenter | string {
  const actions = flatActions(skill.actions);
  const hit = actions.find(
    (action) => action.kind === 'damage' && action.start <= frame && frame <= action.end,
  );
  const selector =
    hit &&
    actions.find(
      (action): action is TimelineAction<'findTarget'> =>
        action.kind === 'findTarget' && action.start === hit.start,
    );
  if (!selector) return 'caster';
  const data = selector.data as { center: number; centerContextKey: string };
  const name = new HGRPEnums(battle).nameOf('ActionTargetType', data.center);
  switch (name) {
    case 'ActionSource':
    case 'ActionOwner':
    case 'MainCharacter':
      return 'caster';
    case 'ContextTarget':
      return { context: data.centerContextKey };
    default:
      return name;
  }
}

// A timeline's actions with those of its branches, in order
function flatActions(actions: readonly HGRPSkillAction[]): HGRPSkillAction[] {
  return actions.flatMap((action) =>
    action.kind === 'branch'
      ? [action, ...flatActions(action.then), ...flatActions(action.else ?? [])]
      : [action],
  );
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

// CompareType.Equals
const COMPARE_EQUALS = 4;

// Whether `conditions` ask only that the caster holds no stack of `buff`
function asksWithout(
  conditions: readonly ({ type: string } & Record<string, unknown>)[],
  buff: string,
) {
  if (conditions.length !== 1) return false;
  const [condition] = conditions;
  const settings = condition.buffSettings as { buffIdList?: string[] } | undefined;
  const value = condition.value as HGRPBlackboardValue | undefined;
  return (
    condition.type.startsWith('CheckBuffStackNum') &&
    settings?.buffIdList?.length === 1 &&
    settings.buffIdList[0] === buff &&
    condition.compareType === COMPARE_EQUALS &&
    value?.useBlackboardKey === false &&
    value.value === 0
  );
}

// The plunge: the bundle's plunging attack start and end skills, both animated. Its clips carry
// the character down where they move it, and it falls straight where they do not, at the
// plunging attack's own speed where its settings override the fall
function plungeOf(battle: HGRPBattle, notes: string[]): HGRPCombatPlan['plunge'] {
  const skill = battle.bundle.plungingAttackStartId;
  const end = battle.bundle.plungingAttackEndId;
  if (typeof skill !== 'string' || !skill || typeof end !== 'string' || !end) return undefined;
  if (!animated(battle, skill) || !animated(battle, end)) {
    notes.push(`plunge ${skill} → ${end} is not in the skill data or plays nothing`);
    return undefined;
  }
  const settings = battle.plungingAttack;
  return {
    skill,
    end,
    dive: settings?.enableOverridePlungingAttackDownSpeed
      ? { speed: settings.overridePlungingAttackDownSpeed }
      : {},
  };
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
      const seconds = valueOf(skill, change.duration);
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
// signal in, the key that cast `id` casts the signal — pressed again, it ends the channel. Not
// where the timeline puts the signal on a key itself (a changeSkill: liino's ultimate)
function channelEnd(
  skill: HGRPSkill,
  id: string,
  keys: Readonly<Record<SkillKey, readonly string[]>>,
  listen: TimelineAction<'listen'>,
  signal: string,
): CombatHook | undefined {
  if (actionsOf(skill, 'changeSkill').some((change) => change.skill === signal)) return undefined;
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

// The buff ids a buff check names (CheckBuffStackNumAdvanced, CheckBuffIdInContextAdvanced)
function buffIdsOf(condition: Record<string, unknown>): string[] {
  const settings = condition.buffSettings as { buffIdList?: unknown[] } | undefined;
  const list = settings?.buffIdList ?? (condition.buffIdList as unknown[] | undefined) ?? [];
  return list.flatMap((entry) =>
    typeof entry === 'string'
      ? [entry]
      : typeof (entry as { value?: unknown })?.value === 'string'
        ? [(entry as { value: string }).value]
        : [],
  );
}

interface ReceiveMoveInputData {
  duration: HGRPBlackboardValue;
  speedType: number;
  speed: HGRPBlackboardValue;
  speedCurve: UnityAnimationCurve;
  speedScale: HGRPBlackboardValue;
  faceToMoveDir: boolean;
  overrideRotateSpeed: boolean;
  rotateSpeed: HGRPBlackboardValue;
  combineRootMotion: boolean;
}

// A ReceiveMoveInputAction as a move window, or why it cannot be had
function moveWindow(
  skill: HGRPSkill,
  action: TimelineAction<'receiveMoveInput'>,
): SkillMoveWindow | string {
  const data = action.data as unknown as ReceiveMoveInputData;
  // Such a window steers the clips' own travel rather than moving the caster beside it
  if (data.combineRootMotion) return 'a move combined with the clips’ travel';
  const duration = valueOf(skill, data.duration);
  const scale = valueOf(skill, data.speedScale);
  if (duration === undefined || scale === undefined)
    return 'a move lasting a value set at run time';
  let speed: (share: number) => number;
  if (data.speedType === FIXED_SPEED) {
    const fixed = valueOf(skill, data.speed);
    if (fixed === undefined) return 'a move at a speed set at run time';
    speed = () => fixed * scale;
  } else if (data.speedType === SPEED_CURVE) {
    let curve: (time: number) => number;
    try {
      curve = unityCurve(data.speedCurve, 'move speed');
    } catch (error) {
      return (error as Error).message;
    }
    speed = (share) => curve(share) * scale;
  } else return `a move at speed type ${data.speedType}`;
  let turnSpeed: number | undefined;
  if (data.overrideRotateSpeed) {
    const degrees = valueOf(skill, data.rotateSpeed);
    if (degrees === undefined) return 'a move turning at a rate set at run time';
    turnSpeed = (degrees * Math.PI) / 180;
  }
  return {
    start: action.start / skill.frameRate,
    end: action.end / skill.frameRate,
    duration,
    speed,
    faceMove: data.faceToMoveDir,
    ...(turnSpeed !== undefined ? { turnSpeed } : {}),
  };
}

/**
 * The combat moves of a character with `battle`'s skill data; `clipName` names a montage's
 * clip in the character's clip pool.
 */
export function hgrpCombat(
  battle: HGRPBattle,
  clipName: (clip: HGRPMontageClip) => string,
  state?: HGRPUltimateState,
): HGRPCombat {
  const plan = hgrpCombatPlan(battle, state ?? HGRP_ULTIMATE_STATES[battle.templateId]);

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
          .filter((mapping) => mapping.cmdType === ATTACK_COMMAND)
          .map((mapping) => ({ ...window(cache), next: segment(mapping.skillId) }))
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
    const own = battle.modes.find((mode) => mode.modeId === def.id)?.locomotion;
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
