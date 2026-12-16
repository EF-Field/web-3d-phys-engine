import { Physics } from '@physics';
import type { CastCenter, CastEffect, MoveTier } from '@ecs/components/combat/CastEffectsComponent';
import type { CombatHook } from '@ecs/components/combat/CombatStatesComponent';
import type { HGRPBattle } from '../formats/battle';

// What a character's moves do to the world around them (CastEffectsComponent). The skill data says
// when a move hits and how far a hit reaches, not what it does to the air or to loose objects:
// that is the engine's own. Every attack's hit sweeps the weapon's blade and a plunging attack's
// landing is a blast of the caster's fall; anything else a move does is a row of HGRP_MOVE_EFFECTS,
// one of the engine's physical effects (WorldEffect) laid at a moment of the move.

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

// m a blow-off or a crush lifts what it throws when its action gives no height of its own: the game
// then plays the target's own blow-off animation, whatever the distance, and this is the height the
// common mob's tops out at (EnemyAnimExtraData blowOffConfig of eny_0053_hsmob)
export const HGRP_BLOW_OFF_HEIGHT = 0.66;

// m under a landing's or a slam's center the ground it hits is found: a body lands on the ground it
// is at (one hitting in the air sets nothing off), a slam strikes down from wherever the caster is
const LANDING_REACH = 0.5;
const SLAM_REACH = 50;

/** A plunging attack's landing: the caster's body hits the ground with what speed it falls at. */
export const HGRP_LANDING: CastEffect = {
  kind: 'lay',
  center: 'caster',
  ground: LANDING_REACH,
  effect: { kind: 'blast', energy: { of: 'fall' } },
};

/** A hit on the ground under `center`, `times` as hard as a plunging attack's landing. */
export function groundSlam(center: CastCenter, times: number, tier?: MoveTier): CastEffect {
  return {
    kind: 'lay',
    center,
    ground: SLAM_REACH,
    effect: { kind: 'blast', energy: { of: 'plunge', times, ...(tier && { tier }) } },
  };
}

/** The upright column of a place: `radius` m round and `height` m tall, its foot `foot` m over it. */
function column(radius: number, height: number, foot = 0): Physics.Volume.Cylinder {
  return { kind: 'cylinder', base: [0, foot, 0], radius, height };
}

/** A row of HGRP_MOVE_EFFECTS: what is laid, and when. */
export interface HGRPMoveEffect {
  // At a frame of the move's timeline, or at its hits: those picked by their place among its
  // damage actions, or all
  at: { frame: number } | { hits: 'all' | readonly number[] };
  // Laid as it is, or made from the move's blackboard (metres)
  effect: CastEffect | ((blackboard: (key: string) => number) => CastEffect);
}

export interface HGRPMoveEffects {
  // Whether the rows are all the move does to the world: it then sweeps, slams and launches
  // nothing besides (a pull is not also a blast)
  only?: boolean;
  effects: readonly HGRPMoveEffect[];
}

// The combo skill's launch: m the leaves are thrown up to against gravity alone, how far apart
// they fly (a share of the throw's speed), and s the field then holds them weightless
const COMBO_LAUNCH_HEIGHT = 2;
const COMBO_LAUNCH_SPREAD = 0.3;
const COMBO_FLOAT_SECONDS = 3;
const COMBO_LAUNCH_SPEED = Math.sqrt(2 * Physics.const.GRAVITY * COMBO_LAUNCH_HEIGHT);
// s the launch takes to spend its speed on gravity: when the field takes over
const COMBO_LAUNCH_RISE = COMBO_LAUNCH_SPEED / Physics.const.GRAVITY;
// m over its ground the combo skill reaches: what rests there and what already flies over it
const COMBO_REACH_HEIGHT = 5;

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

// mifu's pull: m ahead of the caster it throws things to, and how far apart they fly (a share of the
// throw's speed)
const PULL_AHEAD = 2;
const PULL_SPREAD = 0.15;

/** What moves do to the world besides their blades, by skill id: to give a move an effect, add a row. */
export const HGRP_MOVE_EFFECTS: Readonly<Record<string, HGRPMoveEffects>> = {
  // The rope lands at its target and throws all that lies there or flies over it back to the
  // caster's feet, each thing on its own arc against gravity alone
  chr_0031_mifu_normalskill_1: {
    only: true,
    effects: [
      {
        at: { hits: [0] },
        effect: (bb) => ({
          kind: 'lay',
          center: { context: 'targetpos' },
          effect: {
            kind: 'impulse',
            region: column(bb('radius'), bb('height')),
            velocity: { to: { onCaster: [0, 0, PULL_AHEAD] }, rise: COMBO_LAUNCH_HEIGHT },
            spread: PULL_SPREAD,
            ballistic: true,
          },
        }),
      },
    ],
  },
  // The fist coming down after the punch in the air, where and when the move's own effect breaks
  // the ground open (P_fxbat_mifu_skill_ult_start_03_crack, its fissure 2.5 m ahead)
  chr_0031_mifu_ultimate_skill: {
    effects: [{ at: { frame: 100 }, effect: groundSlam({ onCaster: [0, 0, 2.5] }, 1, 'ultimate') }],
  },
  // Each of the skill's four pulses (its hits before the burst) makes its ball a core for
  // SKILL_PULSE_SECONDS, drawing everything in its reach toward it, harder than gravity holds
  // it down everywhere in the reach: what it lifts gathers into a ball about the core, which
  // falls apart between the pulses and after the last
  chr_0013_aglina_normal_skill: {
    only: true,
    effects: [
      {
        at: { hits: [0, 1, 2, 3] },
        effect: (bb) => ({
          kind: 'lay',
          center: 'spawned',
          above: SKILL_CORE_HEIGHT,
          effect: {
            kind: 'field',
            region: column(bb('radius'), 2 * SKILL_CORE_HEIGHT, -SKILL_CORE_HEIGHT),
            law: {
              kind: 'radial',
              strength:
                (-SKILL_CORE_LIFT_MARGIN *
                  Physics.const.GRAVITY *
                  Math.hypot(bb('radius'), SKILL_CORE_HEIGHT)) /
                SKILL_CORE_HEIGHT,
              core: SKILL_CORE_RADIUS,
            },
            damping: SKILL_CORE_DAMPING,
            seconds: SKILL_PULSE_SECONDS,
          },
        }),
      },
    ],
  },
  // The target's place launches everything on its ground or over it, each thing its own way, up
  // against gravity alone (COMBO_LAUNCH_HEIGHT: the height the skill launches its targets to);
  // where the launch would stop, a field cancels gravity for COMBO_FLOAT_SECONDS, holding them
  // with what motion they have left, until gravity comes back and they fall
  chr_0013_aglina_combo_skill: {
    only: true,
    effects: [
      {
        at: { hits: 'all' },
        effect: (bb) => ({
          kind: 'lay',
          center: { context: 'triggerpos' },
          effect: {
            kind: 'impulse',
            region: column(bb('radius'), COMBO_REACH_HEIGHT),
            velocity: [0, COMBO_LAUNCH_SPEED, 0],
            spread: COMBO_LAUNCH_SPREAD,
            ballistic: true,
          },
        }),
      },
      {
        at: { hits: 'all' },
        effect: (bb) => ({
          kind: 'lay',
          center: { context: 'triggerpos' },
          effect: {
            kind: 'field',
            region: column(bb('radius'), COMBO_REACH_HEIGHT + COMBO_LAUNCH_HEIGHT),
            law: { kind: 'uniform', acceleration: [0, Physics.const.GRAVITY, 0] },
            damping: 0,
            delay: COMBO_LAUNCH_RISE,
            seconds: COMBO_FLOAT_SECONDS,
          },
        }),
      },
    ],
  },
  // The place holds what moves in it still for the skill's duration
  chr_0013_aglina_ultimate_skill: {
    only: true,
    effects: [
      {
        at: { hits: 'all' },
        effect: (bb) => ({
          kind: 'lay',
          center: { context: 'triggerpos' },
          effect: {
            kind: 'field',
            region: column(bb('radius'), 3),
            law: { kind: 'uniform', acceleration: [0, 0, 0] },
            damping: 20,
            seconds: bb('duration'),
          },
        }),
      },
    ],
  },
};

// s an effect may take to find where it centers (a point its cast keeps, an entity it spawns)
const FOUND_WITHIN = 0.4;

/** The combat hooks of what HGRP_MOVE_EFFECTS has the moves `ids` do. */
export function moveEffectHooks(battle: HGRPBattle, ids: Iterable<string>): CombatHook[] {
  return [...ids].flatMap((id) => {
    const skill = battle.skills[id];
    const move = HGRP_MOVE_EFFECTS[id];
    if (!skill || !move) return [];
    // A row reads what its skill's data holds: a key the skill lacks is an error in the row
    const blackboard = (name: string) => {
      const value = skill.blackboard[name]?.value;
      if (value === undefined) throw new Error(`[hgrp] ${id}: no blackboard value ${name}`);
      return value;
    };
    const hits = skill.actions.filter((action) => action.kind === 'damage');
    const framesOf = (at: HGRPMoveEffect['at']): number[] => {
      if ('frame' in at) return [at.frame];
      if (at.hits === 'all') return hits.map((hit) => hit.start);
      return at.hits.map((index) => {
        const hit = hits[index];
        if (!hit) throw new Error(`[hgrp] ${id}: no hit ${index}`);
        return hit.start;
      });
    };
    return move.effects.flatMap((row) => {
      const effect = typeof row.effect === 'function' ? row.effect(blackboard) : row.effect;
      return framesOf(row.at).map((frame): CombatHook => ({
        on: { kind: 'marker', skill: id, at: frame / skill.frameRate },
        action: { kind: 'effect', effect, lifetime: { kind: 'seconds', seconds: FOUND_WITHIN } },
      }));
    });
  });
}
