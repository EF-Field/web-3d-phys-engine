import { Physics } from '@physics';
import type { SkillKey } from '@animation/locomotion/graph';
import type { CastCenter, CastEffect, MoveTier } from '@ecs/components/combat/CastEffectsComponent';
import type { CombatHook } from '@ecs/components/combat/CombatStatesComponent';
import type { HGRPBattle } from '../formats/battle';

// What a character's moves and skills do to the world around them (CastEffectsComponent): the
// air and the loose props alike. The skill data says when a skill hits, how hard an impact shakes
// the camera and how far a hit reaches, not what it does to the air or to loose objects: the
// effects and their tuning are the engine's own, written here. Every attack's hit sweeps the
// weapon's blade, a plunging attack's landing throws the air out along the ground, every hit on
// the ground the content declares (HGRP_GROUND_IMPACTS) is a blast as strong as its shake, and a
// skill on a key does what its character's entry says, by template id and key.

// A blade leaves the air it sweeps C_d / 2 of a flat plate's share of its speed, and carries
// what it hits on at most of its speed (a share), throwing it up (m/s). A character's gain
// makes its strikes stronger than real ones (HGRP_GAIN_PARAMS)
export const HGRP_SWEEP: CastEffect = {
  kind: 'sweep',
  tier: 'attack',
  share: Physics.Fluid.Plate.NORMAL / 2,
  transfer: 0.7,
  lift: 2.5,
};

// The share of a landing's energy that goes into the air along the ground, and how far out (m)
const IMPACT_SHARE = 0.1;
export const HGRP_IMPACT_RADIUS = 2;

// The landing of a plunging attack: the air out along the ground from where it lands
export const HGRP_LANDING: CastEffect = {
  kind: 'landing',
  tier: 'attack',
  radius: HGRP_IMPACT_RADIUS,
  share: IMPACT_SHARE,
};

// m/s of the air an impact's camera shake stands for, per unit of its amplitude: a heavy
// skill's slam shakes at about 0.4. A real impact gives the air its share of that energy
const IMPACT_SPEED = 35 * Math.sqrt(IMPACT_SHARE);

/**
 * The moves that hit the ground, by skill id: the camera shakes of the skill's timeline (by their
 * order in it) at which it does. The data marks no hit as one on the ground, so the content
 * declares them; a plunging attack's landing is one without an entry.
 */
export const HGRP_GROUND_IMPACTS: Readonly<Record<string, readonly number[]>> = {};

/**
 * The blast of a move of `tier` hitting the ground at `center`, whose camera shake has
 * `amplitude`, out to `radius` metres. The data says how hard a declared impact shakes, not how
 * much energy it sets free: its shake is the measure.
 */
export function hgrpImpactBlast(
  amplitude: number,
  radius: number,
  center: CastCenter,
  tier: MoveTier,
): CastEffect {
  return { kind: 'blast', tier, center, radius, speed: IMPACT_SPEED * Math.abs(amplitude) };
}

/**
 * An effect at some hits of a skill: `hits` picks them by their place among the skill's damage
 * actions (all of them when absent), `effect` makes it from the skill's blackboard (metres), and
 * it lasts `seconds` from the hit.
 */
export interface HGRPEffectRule {
  hits?: readonly number[];
  seconds: number | { blackboard: string };
  effect: (blackboard: (key: string) => number) => CastEffect;
}

export const HGRP_SKILL_EFFECTS: Readonly<
  Record<string, Partial<Record<SkillKey, readonly HGRPEffectRule[]>>>
> = {
  chr_0013_aglina: {
    // Each pulse of the skill draws what lies along the ground of its reach in toward where it
    // was released; the last hit (its burst) draws nothing
    skill: [
      {
        hits: [0, 1, 2, 3],
        seconds: 0.4,
        effect: (bb) => ({
          kind: 'draw',
          area: { center: 'spawned', radius: bb('radius'), height: 1, above: 0 },
          speed: 6,
        }),
      },
    ],
    // The target's ground throws everything over it up at once
    comboSkill: [
      {
        seconds: 0.1,
        effect: (bb) => ({
          kind: 'kick',
          area: { center: { context: 'triggerpos' }, radius: bb('radius'), height: 2, above: 0 },
          velocity: [0, 8, 0],
        }),
      },
    ],
    // A bolt of air slams down on the place, which then holds what moves in it
    ultimate: [
      {
        seconds: 0.1,
        effect: (bb) => ({
          kind: 'kick',
          area: { center: { context: 'triggerpos' }, radius: bb('radius'), height: 3, above: 1 },
          velocity: [0, -12, 0],
        }),
      },
      {
        seconds: { blackboard: 'duration' },
        effect: (bb) => ({
          kind: 'damp',
          area: { center: { context: 'triggerpos' }, radius: bb('radius'), height: 3, above: 0 },
          rate: 4,
        }),
      },
    ],
  },
};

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
    return list.flatMap((rule) => {
      const seconds =
        typeof rule.seconds === 'number' ? rule.seconds : blackboard(rule.seconds.blackboard);
      const effect = rule.effect(blackboard);
      return hits
        .filter((_, index) => !rule.hits || rule.hits.includes(index))
        .map((hit): CombatHook => ({
          on: { kind: 'marker', skill: id, at: hit.start / skill.frameRate },
          action: { kind: 'effect', effect, lifetime: { kind: 'seconds', seconds } },
        }));
    });
  });
}
