import { audioCues, sequenceDuration, type Sequence } from '@animation/sequence/types';
import { SoundTimeline } from './SoundTimeline';

/**
 * Plays a sequence's audio track and is its clock while it plays (`SequenceRun.clock`). An edit
 * plays it again from where it is; at the end it starts over from 0 when the timeline loops.
 */
export class SequenceAudio {
  private readonly timeline = new SoundTimeline<'track'>();
  private sequence: Sequence | undefined;
  private loop = true;

  /** Decodes a source's file; its length in seconds. */
  async load(source: string, data: ArrayBuffer): Promise<number> {
    return (await this.timeline.load(source, data)).duration;
  }

  has(source: string): boolean {
    return this.timeline.buffer(source) !== undefined;
  }

  get playing(): boolean {
    return this.timeline.playing;
  }

  /** Plays the audio track from timeline time `from`. */
  play(sequence: Sequence, from: number, loop: boolean): void {
    this.sequence = sequence;
    this.loop = loop;
    const cues = audioCues(sequence, from);
    this.timeline.play(
      cues.map((cue) => ({ ...cue, bus: 'track' as const })),
      from,
    );
  }

  stop(): void {
    this.timeline.stop();
  }

  /** The timeline time the sound is at; undefined while it is not playing. */
  now(): number | undefined {
    const time = this.timeline.now();
    if (time === undefined || !this.sequence) return undefined;
    const duration = sequenceDuration(this.sequence);
    if (time < duration) return time;
    if (!this.loop) return duration;
    this.play(this.sequence, 0, true);
    return 0;
  }

  /** Stops, forgets every sound and closes the audio context. */
  dispose(): void {
    this.timeline.dispose();
  }
}
