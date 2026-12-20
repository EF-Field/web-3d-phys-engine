/** What a sound is, for the user to set how loud: a voice or an effect. */
export type SoundKind = 'voice' | 'effect';

export interface SoundVolumes extends Record<SoundKind, number> {
  // Of everything, linear
  master: number;
  muted: boolean;
}

// The set's voices are recorded louder than what sounds under them: at 0.7 the two stand level
export const DEFAULT_SOUND_VOLUMES: Readonly<SoundVolumes> = {
  master: 1,
  voice: 0.7,
  effect: 1,
  muted: false,
};

let volumes: SoundVolumes = { ...DEFAULT_SOUND_VOLUMES };
const listeners = new Set<() => void>();

/** Sets how loud the app is, everything that sounds in it following. */
export function setSoundVolumes(values: Partial<SoundVolumes>): void {
  volumes = { ...volumes, ...values };
  for (const listener of listeners) listener();
}

export function onSoundVolumes(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** How loud everything is, linear. */
export function masterVolume(): number {
  return volumes.muted ? 0 : volumes.master;
}

/** How loud a kind of sound is, linear: the user's volume of it and of everything. */
export function soundVolume(kind: SoundKind): number {
  return masterVolume() * volumes[kind];
}
