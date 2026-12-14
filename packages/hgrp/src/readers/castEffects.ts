import { Physics } from '@physics';
import type { SkillKey } from '@animation/locomotion/graph';
import type { CastCenter, CastEffect } from '@ecs/components/combat/CastEffectsComponent';
import type { CombatHook } from '@ecs/components/combat/CombatStatesComponent';
import type { HGRPBattle } from '../formats/battle';

// What a character's moves and skills do to the world around them (CastEffectsComponent): the
// air and the loose props alike. The skill data says when a skill hits and how far a hit
// reaches, not what it does to the air or to loose objects: the effects and their tuning are the
// engine's own, written here. Every attack's hit sweeps the weapon's blade, a plunging attack's
// landing is an impact of the caster's body by its fall, and a skill on a key does what its
// character's entry says, by template id and key. What a move does by its momentum (a sweep, an impact) is aerodynamic; what a skill does by magic (a pull, a
// lift, a damping) is a body force on what lies in its area.

// A blade leaves the air it sweeps C_d / 2 of a flat plate's share of its speed. A character's
// gain makes its strikes stronger than real ones (HGRP_GAIN_PARAMS); what a strike does to what
// it hits at the simple level is HGRP_SIMPLE_PHYSICS'
export const HGRP_SWEEP: Extract<CastEffect, { kind: 'sweep' }> = {
  kind: 'sweep',
  tier: 'attack',
  share: Physics.Fluid.Plate.NORMAL / 2,
};

// How far apart what a launch throws flies, a share of the throw's speed (ours: the data
// launches one target, not a heap of leaves)
export const HGRP_LAUNCH_SPREAD = 0.3;

/** A plunging attack's landing: the caster's body hits the ground with what speed it falls at. */
export const HGRP_LANDING: CastEffect = { kind: 'impact', center: 'caster' };

/**
 * An effect at some hits of a skill: `hits` picks them by their place among the skill's damage
 * actions (all of them when absent), `effect` makes it from the skill's blackboard (metres), and
 * it lasts `seconds` from the hit: a number, a blackboard value, or until a later hit.
 */
export interface HGRPEffectRule {
  hits?: readonly number[];
  seconds: number | { blackboard: string } | { untilHit: number };
  effect: (blackboard: (key: string) => number) => CastEffect;
}

// The combo skill's launch: m the leaves are thrown up to against gravity alone, how far apart
// they fly (a share of the throw's speed), and s the field then holds them weightless
const COMBO_LAUNCH_HEIGHT = 2;
const COMBO_LAUNCH_SPREAD = 0.3;
const COMBO_FLOAT_SECONDS = 3;
const COMBO_LAUNCH_SPEED = Math.sqrt(2 * Physics.const.GRAVITY * COMBO_LAUNCH_HEIGHT);
// s the launch takes to spend its speed on gravity: when the field takes over
const COMBO_LAUNCH_RISE = COMBO_LAUNCH_SPEED / Physics.const.GRAVITY;

// m over where the skill was released its ball hangs: node qiu001_xishou of
// P_aglina_normal_skill_start_02 (1.5 under its Internal, scaled 0.95), where the burst
// P_aglina_normal_skill_start_04 goes off too
const SKILL_CORE_HEIGHT = 1.5;
// How much harder than gravity the core pulls at the rim of the skill's reach, where its pull is
// most nearly level, and 1/s the motion of what it holds dies away at
const SKILL_CORE_LIFT_MARGIN = 1.2;
const SKILL_CORE_DAMPING = 2;
// m: the ball the core draws its leaves into, within which its pull fades to nothing at its
// center (ours: the data gives the effect's ball no size)
const SKILL_CORE_RADIUS = 0.5;
// s each pulse of the skill draws for (ours: the data times the pulses, not how long each lasts)
const SKILL_PULSE_SECONDS = 0.4;

export const HGRP_SKILL_EFFECTS: Readonly<
  Record<string, Partial<Record<SkillKey, readonly HGRPEffectRule[]>>>
> = {
  chr_0013_aglina: {
    // Each of the skill's four pulses (its hits before the burst) makes its ball a core for
    // SKILL_PULSE_SECONDS, drawing everything in its reach toward it, harder than gravity holds
    // it down everywhere in the reach: what it lifts gathers into a ball about the core, which
    // falls apart between the pulses and after the last
    skill: [
      {
        hits: [0, 1, 2, 3],
        seconds: SKILL_PULSE_SECONDS,
        effect: (bb) => ({
          kind: 'field',
          area: {
            center: 'spawned',
            radius: bb('radius'),
            height: 2 * SKILL_CORE_HEIGHT,
            above: 0,
          },
          at: SKILL_CORE_HEIGHT,
          law: {
            kind: 'radial',
            strength:
              (-SKILL_CORE_LIFT_MARGIN *
                Physics.const.GRAVITY *
                Math.hypot(bb('radius'), SKILL_CORE_HEIGHT)) /
              SKILL_CORE_HEIGHT,
            core: SKILL_CORE_RADIUS,
          },
          rate: SKILL_CORE_DAMPING,
        }),
      },
    ],
    // The target's ground launches everything on it into the air, each thing its own way, up
    // against gravity alone (COMBO_LAUNCH_HEIGHT: the height the skill launches its targets to);
    // where the launch would stop, a field cancels gravity for COMBO_FLOAT_SECONDS, holding them
    // with what motion they have left, until gravity comes back and they fall
    comboSkill: [
      {
        seconds: 0.4,
        effect: (bb) => ({
          kind: 'kick',
          area: { center: { context: 'triggerpos' }, radius: bb('radius'), height: 1, above: 0 },
          velocity: [0, COMBO_LAUNCH_SPEED, 0],
          spread: COMBO_LAUNCH_SPREAD,
          ballistic: true,
        }),
      },
      {
        seconds: COMBO_FLOAT_SECONDS,
        effect: (bb) => ({
          kind: 'field',
          area: { center: { context: 'triggerpos' }, radius: bb('radius'), height: 5, above: 0 },
          law: { kind: 'uniform', acceleration: [0, Physics.const.GRAVITY, 0] },
          rate: 0,
          delay: COMBO_LAUNCH_RISE,
        }),
      },
    ],
    // The place holds what moves in it still for the skill's duration, a field of its own however
    // the cast goes on
    ultimate: [
      {
        seconds: { blackboard: 'duration' },
        effect: (bb) => ({
          kind: 'field',
          area: { center: { context: 'triggerpos' }, radius: bb('radius'), height: 3, above: 0 },
          law: { kind: 'uniform', acceleration: [0, 0, 0] },
          rate: 20,
        }),
      },
    ],
  },
};

/**
 * The skills on the keys whose effects on the world are written here (HGRP_SKILL_EFFECTS): what
 * a rule lays is all such a skill does to the world by its moves, so it sweeps, slams and
 * launches nothing besides (castHooks) — a pull is not also a blast.
 */
export function writtenSkills(
  battle: HGRPBattle,
  base: Partial<Record<SkillKey, string>>,
): Set<string> {
  const rules = HGRP_SKILL_EFFECTS[battle.templateId] ?? {};
  return new Set(
    (Object.keys(rules) as SkillKey[]).flatMap((key) => (base[key] ? [base[key]] : [])),
  );
}

/** The combat hooks of what a character's skills on the keys do (HGRP_SKILL_EFFECTS). */
export function skillEffectHooks(
  battle: HGRPBattle,
  base: Partial<Record<SkillKey, string>>,
): CombatHook[] {
  const rules = HGRP_SKILL_EFFECTS[battle.templateId] ?? {};
  return Object.entries(rules).flatMap(([key, list]) => {
    const id = base[key as SkillKey];
    const skill = id ? battle.skills[id] : undefined;
    if (!id || !skill || !list) return [];
    // A rule reads what its skill's data holds: a key the skill lacks is an error in the rule
    const blackboard = (name: string) => {
      const value = skill.blackboard[name]?.value;
      if (value === undefined) {
        throw new Error(`[hgrp] ${battle.templateId} ${id}: no blackboard value ${name}`);
      }
      return value;
    };
    const hits = skill.actions.filter((action) => action.kind === 'damage');
    const timeOf = (index: number) => {
      const hit = hits[index];
      if (!hit) throw new Error(`[hgrp] ${battle.templateId} ${id}: no hit ${index}`);
      return hit.start / skill.frameRate;
    };
    return list.flatMap((rule) => {
      const effect = rule.effect(blackboard);
      return hits.flatMap((hit, index): CombatHook[] => {
        if (rule.hits && !rule.hits.includes(index)) return [];
        const at = timeOf(index);
        const seconds =
          typeof rule.seconds === 'number'
            ? rule.seconds
            : 'blackboard' in rule.seconds
              ? blackboard(rule.seconds.blackboard)
              : timeOf(rule.seconds.untilHit) - at;
        return [
          {
            on: { kind: 'marker', skill: id, at },
            action: { kind: 'effect', effect, lifetime: { kind: 'seconds', seconds } },
          },
        ];
      });
    });
  });
}
