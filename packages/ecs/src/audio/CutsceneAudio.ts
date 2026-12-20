import { itemsGoingRound } from '@animation/cutscene/evaluate';
import type { CutsceneSources } from '@animation/cutscene/sources';
import type { Cutscene, CutsceneSound, CutsceneSpan } from '@animation/cutscene/types';
import type { FacialRig, FacialSampler } from '@animation/facial/facial';
import { speechSampler, type SpeechTrack, type Vowel } from '@animation/facial/lipSync';
import { itemLength, soundCue, type SequenceItem } from '@animation/sequence/types';
import { speechOf } from './speech';
import { SoundTimeline, type GainKey, type TimelineSound } from './SoundTimeline';

export type CutsceneBus = CutsceneSound['bus'];

/** The sound's gain over its cut, with its fades; fades too long for the cut meet inside it. */
export function soundGains(sound: CutsceneSound): GainKey[] {
  const { start, gain = 1, fadeIn = 0, fadeOut = 0 } = sound;
  const length = itemLength(sound);
  const shrink = Math.min(1, length / (fadeIn + fadeOut || length));
  const keys: GainKey[] = [];
  if (fadeIn > 0) keys.push({ time: start, gain: 0 });
  keys.push({ time: start + fadeIn * shrink, gain: gain * shrink });
  if (fadeOut > 0) {
    const falls = start + length - fadeOut * shrink;
    if (falls > keys[keys.length - 1].time) keys.push({ time: falls, gain: gain * shrink });
    keys.push({ time: start + length, gain: 0 });
  }
  return keys;
}

/** The cutscene's sounds still to play, or playing, when its timeline is at `from`. */
export function cutsceneSounds(
  sounds: readonly CutsceneSound[],
  from: number,
): TimelineSound<CutsceneBus>[] {
  return sounds.flatMap((sound) => {
    const cue = soundCue(sound, from);
    return cue ? [{ ...cue, bus: sound.bus, gains: soundGains(sound) }] : [];
  });
}

/**
 * What an actor's mouth follows: its lip track, or without one its voices, whose cuts then name
 * the sound as the lip source (`CutsceneAudio.speech`).
 */
export function lipItems(cutscene: Cutscene, actor: string): SequenceItem[] {
  const lip = cutscene.actors.find(({ id }) => id === actor)?.lip ?? [];
  if (lip.length > 0) return lip;
  return cutscene.sounds.filter((sound) => sound.bus === 'voice' && sound.actor === actor);
}

// How often the loop has been gone round by `time`, which runs on
function roundAt(loop: CutsceneSpan, time: number): number {
  return Math.max(0, Math.floor((time - loop.start) / loop.duration));
}

/**
 * Plays a cutscene's sounds, voice, music and effects each at a volume of its own, and is the
 * cutscene's clock while it plays. A cutscene with no sound at hand has no clock here, and runs
 * on the frame loop's.
 */
export class CutsceneAudio {
  private readonly timeline = new SoundTimeline<CutsceneBus>();
  // While going round a loop: how many rounds are scheduled, always one ahead of the one heard, so
  // that it starts on time
  private round:
    | { cutscene: Cutscene; loop: CutsceneSpan; speed: number; laid: number }
    | undefined;

  /** Decodes every sound the cutscene names; gives the ones that could not be had. */
  async load(cutscene: Cutscene, sources: CutsceneSources): Promise<string[]> {
    const names = [...new Set(cutscene.sounds.map(({ source }) => source))];
    const missing = await Promise.all(
      names.map(async (name) => {
        if (this.timeline.buffer(name)) return [];
        try {
          const data = await sources.sound(name);
          if (!data) return [name];
          await this.timeline.load(name, data);
          return [];
        } catch (error) {
          console.warn(`cutscene ${cutscene.id}: no sound ${name}`, error);
          return [name];
        }
      }),
    );
    return missing.flat();
  }

  /** What a loaded voice says, for the mouth; worked out on first asking. */
  speech(source: string): SpeechTrack | undefined {
    const buffer = this.timeline.buffer(source);
    return buffer && speechOf(buffer);
  }

  volume(bus: CutsceneBus): number {
    return this.timeline.volume(bus);
  }

  setVolume(bus: CutsceneBus, volume: number): void {
    this.timeline.setVolume(bus, volume);
  }

  get playing(): boolean {
    return this.timeline.playing;
  }

  /** Plays from `from`, round the loop if it has one to go round in (`CutsceneSoundtrack.play`). */
  play(cutscene: Cutscene, from: number, speed = 1, goesRound = false): void {
    this.round = undefined;
    if (!cutscene.sounds.some(({ source }) => this.timeline.buffer(source))) {
      this.timeline.stop();
      return;
    }
    const { loop, sounds } = cutscene;
    if (loop && goesRound) {
      const laid = roundAt(loop, from) + 1;
      const all = itemsGoingRound(sounds, loop, laid, from);
      this.timeline.play(cutsceneSounds(all, from), from, speed);
      if (this.timeline.playing) this.round = { cutscene, loop, speed, laid };
    } else {
      this.timeline.play(cutsceneSounds(sounds, from), from, speed);
    }
  }

  stop(): void {
    this.round = undefined;
    this.timeline.stop();
  }

  /** The time being heard, running on past the last sound; undefined while not playing. */
  now(): number | undefined {
    const time = this.timeline.now();
    if (time !== undefined) this.layNextRound(time);
    return time;
  }

  private layNextRound(time: number): void {
    const { round } = this;
    if (!round) return;
    const { cutscene, loop, speed, laid } = round;
    const at = roundAt(loop, time);
    if (at < laid) return;
    if (at > laid) {
      // Nobody asked for as long as a round, the page being hidden: it was silent meanwhile
      this.play(cutscene, time, speed, true);
      return;
    }
    round.laid++;
    const again = cutscene.sounds.flatMap((sound) =>
      sound.start >= loop.start && sound.start < loop.start + loop.duration
        ? { ...sound, start: sound.start + round.laid * loop.duration }
        : [],
    );
    this.timeline.add(cutsceneSounds(again, time), time);
  }

  dispose(): void {
    this.timeline.dispose();
  }
}

/** The mouth an actor speaks with: its face rig, and the rig's ctrl of each vowel. */
export interface CutsceneMouth {
  rig: FacialRig;
  vowels: Readonly<Record<Vowel, string>>;
}

/**
 * `sources` with the voices among them heard: a lip source that names a sound `audio` has loaded
 * (`lipItems`) is that voice on the actor's mouth.
 */
export function withSpeech(
  sources: CutsceneSources,
  audio: CutsceneAudio,
  mouthOf: (actor: string) => CutsceneMouth | undefined,
): CutsceneSources {
  const fitted = new Map<string, FacialSampler>();
  return {
    clip: (actor, source) => sources.clip(actor, source),
    camera: (source) => sources.camera(source),
    sound: (source) => sources.sound(source),
    facial(actor, source) {
      const key = `${actor} ${source}`;
      let sampler = fitted.get(key);
      if (sampler) return sampler;
      const speech = audio.speech(source);
      if (!speech) return sources.facial(actor, source);
      const mouth = mouthOf(actor);
      if (!mouth) return undefined;
      sampler = speechSampler(speech, mouth.vowels, mouth.rig);
      fitted.set(key, sampler);
      return sampler;
    },
  };
}
