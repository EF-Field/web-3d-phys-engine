import { MotionSourceComponent } from '@ecs/components/combat/MotionSourceComponent';
import { type HGRPGain, type HGRPPhysique, hgrpMotionSource } from '@hgrp/physique/physique';
import type { HGRPStageCharacter } from './characters';

/** Sets a field of the character's physique; a character under control moves by it at once. */
export function setCharacterPhysique<K extends keyof HGRPPhysique>(
  character: HGRPStageCharacter,
  name: K,
  value: HGRPPhysique[K],
): void {
  character.physiqueOverrides[name] = value;
  applyPhysics(character);
}

/** Sets a factor of the character's gain; a character under control moves by it at once. */
export function setCharacterGain<K extends keyof HGRPGain>(
  character: HGRPStageCharacter,
  name: K,
  value: HGRPGain[K],
): void {
  character.gainOverrides[name] = value;
  applyPhysics(character);
}

/** Forgets what the user set of the character's physique and gain. */
export function resetCharacterPhysics(character: HGRPStageCharacter): void {
  character.physiqueOverrides = {};
  character.gainOverrides = {};
  applyPhysics(character);
}

function applyPhysics(character: HGRPStageCharacter): void {
  const source = character.entity?.tryGetComponent(MotionSourceComponent);
  if (!source) return;
  const { gain, ...body } = hgrpMotionSource(character);
  Object.assign(source, body, { gain: { ...gain, tier: { ...gain.tier } } });
}
