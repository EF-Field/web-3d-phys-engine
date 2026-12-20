import type { SoundEvents } from '@ecs/audio/events';
import type { IdleTalkProps } from '@ecs/components/audio/IdleTalkComponent';
import type { SpeakerVoices } from '@ecs/components/audio/SpeakerComponent';

export const HGRP_SOUNDS_SCHEMA = 2;

/**
 * What a character sounds like (`<actor>/sounds.json`, hgrp-cook battle): the sound events its
 * skills, hits, projectiles, clips and lines name, whose files are `<actor>/audio/<file>`, or where
 * the file's name says from the set's root, and what it says at each trigger (null: it has no voice
 * in the set).
 */
export interface HGRPSounds {
  schemaVersion: typeof HGRP_SOUNDS_SCHEMA;
  events: SoundEvents;
  // Those to be heard of it past its skills: what its clips name (steps, cloth, voices), its idle talk
  ambient: readonly string[];
  voices: SpeakerVoices | null;
  // What it says with nothing asked of it
  idle: IdleTalkProps | null;
}
