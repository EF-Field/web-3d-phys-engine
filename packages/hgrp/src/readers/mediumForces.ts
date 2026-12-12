import type { SkillKey } from '@animation/locomotion/graph';
import type { CombatHook } from '@ecs/components/combat/CombatStatesComponent';
import type { MediumForceEffect } from '@ecs/components/combat/MediumForceSourceComponent';
import type { HGRPBattle } from '../formats/battle';

// The forces a character's skills put on the medium (MediumForceSourceComponent), per hit of
// the skill's timeline (its damage actions): the engine's own magic, written here per character
// and key. The skill data says when a skill hits and how far it reaches (its blackboard), not
// what it does to the air.

/**
 * A force at some hits of a skill: `hits` picks them by their place among the skill's damage
 * actions (all of them when absent), `effect` makes the force from the skill's blackboard
 * (metres), and it lasts `seconds` from the hit.
 */
export interface HGRPForceRule {
  hits?: readonly number[];
  seconds: number | { blackboard: string };
  effect: (blackboard: (key: string, fallback: number) => number) => MediumForceEffect;
}

export const HGRP_MEDIUM_FORCES: Readonly<
  Record<string, Partial<Record<SkillKey, readonly HGRPForceRule[]>>>
> = {
  chr_0013_aglina: {
    // Each pull of the skill draws the air along the ground of its reach in toward where it was
    // released; the last hit (its burst) pulls nothing
    skill: [
      {
        hits: [0, 1, 2, 3],
        seconds: 0.4,
        effect: (bb) => ({
          kind: 'attract',
          center: 'spawned',
          radius: bb('radius', 5),
          height: 1,
          speed: 3,
          above: 0,
        }),
      },
    ],
    // The target's ground throws the air over it up at once
    comboSkill: [
      {
        seconds: 0.1,
        effect: (bb) => ({
          kind: 'kick',
          center: { context: 'triggerpos' },
          radius: bb('radius', 3),
          height: 2,
          above: 0,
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
          center: { context: 'triggerpos' },
          radius: bb('radius', 5),
          height: 3,
          above: 1,
          velocity: [0, -12, 0],
        }),
      },
      {
        seconds: { blackboard: 'duration' },
        effect: (bb) => ({
          kind: 'damp',
          center: { context: 'triggerpos' },
          radius: bb('radius', 5),
          height: 3,
          above: 0,
          rate: 4,
        }),
      },
    ],
  },
};

/** The combat hooks that put a character's skills' forces on the medium (HGRP_MEDIUM_FORCES). */
export function mediumForceHooks(
  battle: HGRPBattle,
  base: Partial<Record<SkillKey, string>>,
): CombatHook[] {
  const rules = HGRP_MEDIUM_FORCES[battle.templateId] ?? {};
  return Object.entries(rules).flatMap(([key, list]) => {
    const id = base[key as SkillKey];
    const skill = id ? battle.skills[id] : undefined;
    if (!id || !skill || !list) return [];
    const blackboard = (name: string, fallback: number) =>
      skill.blackboard[name]?.value ?? fallback;
    const hits = skill.actions.filter((action) => action.kind === 'damage');
    return list.flatMap((rule) => {
      const seconds =
        typeof rule.seconds === 'number' ? rule.seconds : blackboard(rule.seconds.blackboard, 1);
      const effect = rule.effect(blackboard);
      return hits
        .filter((_, index) => !rule.hits || rule.hits.includes(index))
        .map((hit): CombatHook => ({
          on: { kind: 'marker', skill: id, at: hit.start / skill.frameRate },
          action: { kind: 'force', effect, lifetime: { kind: 'seconds', seconds } },
        }));
    });
  });
}
