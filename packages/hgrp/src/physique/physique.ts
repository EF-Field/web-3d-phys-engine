import type { MotionSourceProps } from '@ecs/components/combat/MotionSourceComponent';
import {
  SIMPLE_PHYSICS,
  type SimplePhysicsConfig,
} from '@ecs/components/physics/SimplePhysicsComponent';
import { type ParamSchema, type ParamValues, withParamDefaults } from '@renderer/params/schema';
import { HGRP_BODY_TYPES, HGRP_CHARACTER_PHYSIQUE, HGRP_WEAPON_MASS } from './data';

/**
 * A character's physique, physical quantities in SI: its body (what its walk drags the air with)
 * and its weapon's mass (what bounds a sweep).
 */
export const HGRP_PHYSIQUE_PARAMS = {
  mass: { type: 'f32', default: 60, min: 20, max: 300, step: 1 },
  height: { type: 'f32', default: 1.65, min: 0.5, max: 3, step: 0.05 },
  volume: { type: 'f32', default: 0.065, min: 0.01, max: 0.5, step: 0.005 },
  weaponMass: { type: 'f32', default: 0, min: 0, max: 30, step: 0.5 },
} as const satisfies ParamSchema;

export type HGRPPhysique = ParamValues<typeof HGRP_PHYSIQUE_PARAMS>;

/**
 * How many times harder than real ones a character's moves push, dimensionless: its blade's
 * strikes, with the factor of its move's tier on top; its impacts (a body landing, a blade
 * striking the ground) give the world their kinetic energy times `impact`, `ground` of it to the
 * ground (jolting what lies on it) and the rest to the air; how much of its speed into the
 * ground the air wave a strike throws off turns back with.
 * Its own walk is its drag and takes none.
 */
export const HGRP_GAIN_PARAMS = {
  strike: { type: 'f32', default: 5, min: 0, max: 20, step: 0.5 },
  impact: { type: 'f32', default: 1, min: 0, max: 2, step: 0.05 },
  attack: { type: 'f32', default: 1, min: 0, max: 10, step: 0.25 },
  skill: { type: 'f32', default: 2, min: 0, max: 10, step: 0.25 },
  ultimate: { type: 'f32', default: 4, min: 0, max: 20, step: 0.25 },
  rebound: { type: 'f32', default: 0.6, min: 0, max: 1, step: 0.05 },
  ground: { type: 'f32', default: 0.5, min: 0, max: 1, step: 0.05 },
} as const satisfies ParamSchema;

export type HGRPGain = ParamValues<typeof HGRP_GAIN_PARAMS>;

/**
 * The set's simple physics (SimplePhysicsComponent): a strike of any tier carries what it hits
 * on at most of its blade's speed and throws it up 2.5 m/s, so a slash through litter looks like
 * one; a body walking into a heap shoves it as the engine's does.
 */
export const HGRP_SIMPLE_PHYSICS: SimplePhysicsConfig = {
  sweep: {
    attack: { transfer: 0.7, lift: 2.5 },
    skill: { transfer: 0.7, lift: 2.5 },
    ultimate: { transfer: 0.7, lift: 2.5 },
  },
  shove: SIMPLE_PHYSICS.shove,
};

/** What a character's physique and gain are drawn from: who it is, its build and its weapon. */
export interface HGRPPhysicsSource {
  // Its folder (HGRPCharacter.label)
  label: string;
  bodyType: string | undefined;
  weapon?: { type: string };
  // What the user set, over the character's own
  physiqueOverrides: Partial<HGRPPhysique>;
  gainOverrides: Partial<HGRPGain>;
}

/**
 * A character's physique: the defaults, its body type's build, its weapon type's mass, its own
 * entry, then what the user set.
 */
export function hgrpPhysique(character: HGRPPhysicsSource): HGRPPhysique {
  const { label, bodyType, weapon } = character;
  return withParamDefaults(HGRP_PHYSIQUE_PARAMS, {
    ...(bodyType && HGRP_BODY_TYPES[bodyType]),
    weaponMass: (weapon && HGRP_WEAPON_MASS[weapon.type]) || 0,
    ...HGRP_CHARACTER_PHYSIQUE[label],
    ...character.physiqueOverrides,
  });
}

/** A character's gain: the defaults, then what the user set. */
export function hgrpGain(character: HGRPPhysicsSource): HGRPGain {
  return withParamDefaults(HGRP_GAIN_PARAMS, character.gainOverrides);
}

/**
 * The character as what moves, by its physique and gain; how high it jumps is its movement's
 * (MotionSourceProps `jumpHeight`), not its physique's.
 */
export function hgrpMotionSource(
  character: HGRPPhysicsSource,
): Omit<MotionSourceProps, 'jumpHeight'> {
  const { mass, volume, height, weaponMass } = hgrpPhysique(character);
  const { strike, impact, attack, skill, ultimate, rebound, ground } = hgrpGain(character);
  return {
    mass,
    volume,
    height,
    weaponMass,
    gain: { strike, impact, tier: { attack, skill, ultimate }, rebound, ground },
  };
}
