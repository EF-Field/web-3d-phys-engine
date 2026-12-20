import { DEFAULT_SOUND_VOLUMES } from '@ecs/audio/volumes';
import type { ParamSchema } from '@renderer/params/schema';

const volume = (value: number) =>
  ({ type: 'f32', default: value, min: 0, max: 1, step: 0.01 }) as const;

/** How loud the app is (setSoundVolumes), for any stage's settings. */
export const SOUND_VOLUME_PARAMS = {
  muted: { type: 'bool', default: DEFAULT_SOUND_VOLUMES.muted },
  master: volume(DEFAULT_SOUND_VOLUMES.master),
  voice: volume(DEFAULT_SOUND_VOLUMES.voice),
  effect: volume(DEFAULT_SOUND_VOLUMES.effect),
} as const satisfies ParamSchema;
