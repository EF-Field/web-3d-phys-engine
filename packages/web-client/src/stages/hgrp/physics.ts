import { MotionSourceComponent } from '@ecs/components/combat/MotionSourceComponent';
import { type HGRPGain, type HGRPPhysique, hgrpMotionSource } from '@hgrp/physique/physique';
import { applyHGRPClipCloth } from '@hgrp/prefabs/animator';
import type { HGRPClothClips } from '@hgrp/prefabs/character';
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

/** Has the character's cloth on or off whatever is set for every character; undefined: as that. */
export function setCharacterCloth(
  character: HGRPStageCharacter,
  clips: HGRPClothClips,
  on: boolean | undefined,
): void {
  if (on === undefined) delete character.clothOverrides[clips];
  else character.clothOverrides[clips] = on;
  applyHGRPClipCloth(character);
}

/** Whether the user set anything of the character's physics. */
export const hasCharacterPhysics = (character: HGRPStageCharacter): boolean =>
  [character.physiqueOverrides, character.gainOverrides, character.clothOverrides].some(
    (set) => Object.keys(set).length > 0,
  );

/** Forgets what the user set of the character's physique, gain and cloth. */
export function resetCharacterPhysics(character: HGRPStageCharacter): void {
  character.physiqueOverrides = {};
  character.gainOverrides = {};
  character.clothOverrides = {};
  applyPhysics(character);
  applyHGRPClipCloth(character);
}

function applyPhysics(character: HGRPStageCharacter): void {
  const source = character.entity?.tryGetComponent(MotionSourceComponent);
  if (!source) return;
  const { gain, ...body } = hgrpMotionSource(character);
  Object.assign(source, body, { gain: { ...gain, tier: { ...gain.tier } } });
}
