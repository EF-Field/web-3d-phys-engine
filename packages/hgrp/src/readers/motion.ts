import type {
  MotionEffect,
  MotionSourceProps,
} from '@ecs/components/combat/MotionImpulsesComponent';

// What a character's moves give the world as momentum (MotionSourceComponent). The skill data
// says when a skill hits and when a plunge lands, not how heavy anything is: the masses and the
// shares are the engine's own, written here.

// kg, m³ and m of a character
const BODY = { mass: 60, volume: 0.065, height: 1.65 };

// kg of a weapon by its type. A type with no entry is not swung through the air
const WEAPON_MASS: Readonly<Record<string, number>> = {
  claym: 6,
  lance: 3,
  sword: 1.5,
};

// The share of its own speed a blade leaves the air it sweeps with. 0.6 is a flat plate's drag;
// above it the swing is stronger than a real one, and the weapon's own momentum bounds it
export const HGRP_SWEEP_SHARE = 3;

// The share of a landing's energy that goes into the air along the ground, and how far out
export const HGRP_SLAM: Extract<MotionEffect, { kind: 'slam' }> = {
  kind: 'slam',
  share: 0.1,
  radius: 2,
};

/** The character as what moves, wielding a weapon of `weaponType`. */
export function hgrpMotionBody(weaponType: string | undefined): MotionSourceProps {
  return { ...BODY, weaponMass: (weaponType && WEAPON_MASS[weaponType]) || 0 };
}

export const HGRP_ATTACK_MOTION: MotionEffect = { kind: 'sweep', share: HGRP_SWEEP_SHARE };
