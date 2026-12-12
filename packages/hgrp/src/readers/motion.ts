import type {
  MotionEffect,
  MotionSourceProps,
  MotionTier,
} from '@ecs/components/combat/MotionImpulsesComponent';
import type { StrikeCenter } from '@ecs/components/combat/PropStrikesComponent';
import { AIR_DENSITY } from '@physics/fluid/air';
import { PLATE_NORMAL } from '@physics/fluid/plate';
import { type ParamSchema, type ParamValues, withParamDefaults } from '@renderer/params/schema';
import { HGRP_IMPACT_PEAK } from './propStrikes';

// What a character's moves give the world as momentum (MotionSourceComponent). The skill data
// says when a skill hits and when a plunge lands, not how heavy anything is: the masses and the
// shares are the engine's own, written here.

/**
 * A character's physics block: its body (what its walk drags the air with), its weapon's mass
 * (what bounds a sweep), how much harder than real ones its blade's strikes and its impacts
 * (landings, slams) push the air, and the power of its attacks', skills' and ultimates' moves
 * on top of that. Its own walk is its drag and takes no factor.
 */
export const HGRP_PHYSICS_PARAMS = {
  mass: { type: 'f32', default: 60, min: 20, max: 300, step: 1 },
  height: { type: 'f32', default: 1.65, min: 0.5, max: 3, step: 0.05 },
  volume: { type: 'f32', default: 0.065, min: 0.01, max: 0.5, step: 0.005 },
  weaponMass: { type: 'f32', default: 0, min: 0, max: 30, step: 0.5 },
  strikeForce: { type: 'f32', default: 5, min: 0, max: 20, step: 0.5 },
  impactForce: { type: 'f32', default: 4, min: 0, max: 20, step: 0.5 },
  attackPower: { type: 'f32', default: 1, min: 0, max: 10, step: 0.25 },
  skillPower: { type: 'f32', default: 2, min: 0, max: 10, step: 0.25 },
  ultimatePower: { type: 'f32', default: 4, min: 0, max: 20, step: 0.25 },
} as const satisfies ParamSchema;

export type HGRPPhysics = ParamValues<typeof HGRP_PHYSICS_PARAMS>;

// A body type's build (the `_common/<bodyType>` locomotion set it moves with): kg, m standing,
// and m³ at a body's density, about water's
const BODY_TYPES: Readonly<Record<string, Partial<HGRPPhysics>>> = {
  loli: build(32, 1.4),
  littleboy: build(30, 1.35),
  girl: build(48, 1.58),
  boy: build(55, 1.68),
  lady: build(58, 1.68),
  gentleman: build(75, 1.82),
  tallmale: build(95, 1.98),
  panda: build(110, 2),
};

function build(mass: number, height: number): Partial<HGRPPhysics> {
  return { mass, height, volume: mass / 1010 };
}

// kg of a weapon by its type. A type with no entry is not swung through the air
const WEAPON_MASS: Readonly<Record<string, number>> = {
  claym: 6,
  lance: 3,
  sword: 1.5,
};

// A character's own block, by its folder (HGRPCharacter.label), over the defaults
export const HGRP_CHARACTER_PHYSICS: Readonly<Record<string, Partial<HGRPPhysics>>> = {};

/** What a character's physics block is drawn from: who it is, its build and its weapon. */
export interface HGRPPhysicsSource {
  // Its folder (HGRPCharacter.label)
  label: string;
  bodyType?: string;
  weaponType?: string;
}

/**
 * The physics block of a character: the defaults, its body type's build, its weapon type's
 * mass, its own entry, then what the user set (`overrides`).
 */
export function hgrpPhysics(
  { label, bodyType, weaponType }: HGRPPhysicsSource,
  overrides: Partial<HGRPPhysics> = {},
): HGRPPhysics {
  return withParamDefaults(HGRP_PHYSICS_PARAMS, {
    ...(bodyType && BODY_TYPES[bodyType]),
    weaponMass: (weaponType && WEAPON_MASS[weaponType]) || 0,
    ...HGRP_CHARACTER_PHYSICS[label],
    ...overrides,
  });
}

/** The character as what moves, by its physics block. */
export function hgrpMotionSource(physics: HGRPPhysics): MotionSourceProps {
  return {
    mass: physics.mass,
    volume: physics.volume,
    height: physics.height,
    weaponMass: physics.weaponMass,
    force: {
      strike: physics.strikeForce,
      impact: physics.impactForce,
      power: {
        attack: physics.attackPower,
        skill: physics.skillPower,
        ultimate: physics.ultimatePower,
      },
    },
  };
}

// The share of its own speed a blade leaves the air it sweeps with: C_d / 2 of a flat plate's. A
// character's block makes its strikes stronger than real ones (strikeForce)
export const HGRP_SWEEP_SHARE = PLATE_NORMAL / 2;

// The share of an impact's energy that goes into the air along the ground
const IMPACT_SHARE = 0.1;
// m: how far out a landing's air goes, and an impact's whose skill names no reach
export const HGRP_IMPACT_RADIUS = 2;

export const HGRP_SLAM: Extract<MotionEffect, { kind: 'slam' }> = {
  kind: 'slam',
  tier: 'attack',
  share: IMPACT_SHARE,
  radius: HGRP_IMPACT_RADIUS,
};

/**
 * The moves that hit the ground, by skill id: the camera shakes of the skill's timeline (by their
 * order in it) at which it does. The data marks no hit as one on the ground, so the content
 * declares them; a plunging attack's landing is one without an entry.
 */
export const HGRP_GROUND_IMPACTS: Readonly<Record<string, readonly number[]>> = {};

/** A blade's sweep through a hit of a move of `tier`. */
export function hgrpSweepMotion(tier: MotionTier): MotionEffect {
  return { kind: 'sweep', tier, share: HGRP_SWEEP_SHARE };
}

/**
 * The ground impact of a move of `tier` whose camera shake has `amplitude`, out to `radius`
 * metres around `center`: the energy of the air within that hemisphere moving at the speed the
 * shake stands for, its share of which goes into the air. The data says how hard a declared
 * impact shakes, not how much energy it sets free: its shake is the measure.
 */
export function hgrpImpactMotion(
  amplitude: number,
  radius: number,
  center: StrikeCenter,
  tier: MotionTier,
): MotionEffect {
  const air = AIR_DENSITY * (2 / 3) * Math.PI * radius ** 3;
  const speed = HGRP_IMPACT_PEAK * Math.abs(amplitude);
  return { kind: 'blast', tier, energy: 0.5 * air * speed * speed * IMPACT_SHARE, radius, center };
}
