import type { MoveTier } from '@ecs/components/combat/CastEffectsComponent';
import type { HGRPPhysique } from './physique';

// What the cooked data does not say about the characters' bodies: their builds, their weapons'
// masses and a character's own build where its body type's does not fit it. Every number here is
// a physical quantity in SI; the factors that make moves stronger than real ones are the gain
// (HGRP_GAIN_PARAMS).

// kg/m³ of a human body, about water's
const BODY_DENSITY = 1010;

function build(mass: number, height: number): Partial<HGRPPhysique> {
  return { mass, height, volume: mass / BODY_DENSITY };
}

/** A body type's build (the `_common/<bodyType>` locomotion set it moves with): kg, m standing. */
export const HGRP_BODY_TYPES: Readonly<Record<string, Partial<HGRPPhysique>>> = {
  loli: build(32, 1.4),
  littleboy: build(30, 1.35),
  girl: build(48, 1.58),
  boy: build(55, 1.68),
  lady: build(58, 1.68),
  gentleman: build(75, 1.82),
  tallmale: build(95, 1.98),
  panda: build(110, 1.5),
};

/** kg of a weapon by its type. A type with no entry is not swung through the air. */
export const HGRP_WEAPON_MASS: Readonly<Record<string, number>> = {
  claym: 6,
  lance: 3,
  sword: 1.5,
};

/** A character's own build, by its folder (HGRPCharacter.label), over its body type's. */
export const HGRP_CHARACTER_PHYSIQUE: Readonly<Record<string, Partial<HGRPPhysique>>> = {
  // A panda that stands near 2 m, with the body type's mass
  dapan: { height: 2 },
};

/**
 * kg/m³ of an enemy's outline: flesh and stone alike are near water once the hollows of armour,
 * cloth and fur are counted in, and an enemy's size is what tells it from another.
 */
export const HGRP_ENEMY_DENSITY = 1000;

/** Heat a hit lays where it lands: K of what fills its volumes, W/m²K onto what lies there, seconds. */
export interface HGRPHitHeat {
  temperature: number;
  conductance: number;
  seconds: number;
}

/**
 * The heat of a fire hit by its move's tier: a burst of flame gas, forced over what it reaches
 * (a jet's convection, some hundreds of W/m²K), hotter and longer from an attack's to an
 * ultimate's.
 */
export const HGRP_FIRE_HEAT: Readonly<Record<MoveTier, HGRPHitHeat>> = {
  attack: { temperature: 1500, conductance: 200, seconds: 0.4 },
  skill: { temperature: 1700, conductance: 200, seconds: 0.5 },
  ultimate: { temperature: 2100, conductance: 300, seconds: 0.8 },
};
