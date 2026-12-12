import { MotionSourceComponent } from '@ecs/components/combat/MotionImpulsesComponent';
import { type HGRPPhysics, hgrpMotionSource, hgrpPhysics } from '@hgrp/readers/motion';
import type { HGRPStageCharacter } from './characters';

/** The character's physics block as it stands: its own, under what the user set. */
export function characterPhysics(character: HGRPStageCharacter): HGRPPhysics {
  return hgrpPhysics(
    { label: character.label, bodyType: character.bodyType, weaponType: character.weapon?.type },
    character.physics,
  );
}

/** Sets a field of the character's physics block; a character under control moves by it at once. */
export function setCharacterPhysics<K extends keyof HGRPPhysics>(
  character: HGRPStageCharacter,
  name: K,
  value: HGRPPhysics[K],
): void {
  character.physics[name] = value;
  applyPhysics(character);
}

/** Forgets what the user set of the character's physics block. */
export function resetCharacterPhysics(character: HGRPStageCharacter): void {
  character.physics = {};
  applyPhysics(character);
}

function applyPhysics(character: HGRPStageCharacter): void {
  const source = character.entity?.tryGetComponent(MotionSourceComponent);
  if (!source) return;
  const { force, ...body } = hgrpMotionSource(characterPhysics(character));
  Object.assign(source, body, { force: { ...force } });
}
