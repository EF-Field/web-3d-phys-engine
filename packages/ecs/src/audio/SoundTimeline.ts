import type { AudioCue } from '@animation/sequence/types';

/** A gain the sound has at a timeline time; between two it goes linearly, past them it holds. */
export interface GainKey {
  time: number;
  gain: number;
}

export interface TimelineSound<Bus extends string> extends AudioCue {
  bus: Bus;
  // By time, at least one; absent, as recorded
  gains?: readonly GainKey[];
}

// Seconds a bus takes most of the way to a new volume, so a slider makes no clicks
const VOLUME_SMOOTHING = 0.02;

// Seconds over which the frames' clock is drawn to the sound card's: long beside the blocks the
// latter moves in, short beside how long the two take to drift audibly apart
const CLOCK_SMOOTHING = 1;
// Seconds the two may differ by before it is no wavering: the sound was held up, or began
const CLOCK_SLIP = 0.1;

// The time of the frame being made, seconds: one for the whole frame, evenly spaced as the frames
// are shown, as no clock read while making it is
function frameTime(): number {
  const time = globalThis.document?.timeline.currentTime;
  return (typeof time === 'number' ? time : performance.now()) / 1000;
}

function gainAt(keys: readonly GainKey[], time: number): number {
  const next = keys.findIndex((key) => key.time > time);
  if (next < 0) return keys[keys.length - 1].gain;
  if (next === 0) return keys[0].gain;
  const a = keys[next - 1];
  const b = keys[next];
  return a.gain + ((b.gain - a.gain) * (time - a.time)) / (b.time - a.time);
}

/**
 * Plays sounds placed on a timeline, each through its bus, and tells the timeline's time by the
 * sound card's clock rather than the frame loop's, so a long piece of music and the motion never
 * drift apart. That clock moves in blocks of sound, which are not frames: motion read off it
 * would stutter, so the time told moves on by the frames' and only keeps to it. Every start, seek or change of speed schedules the sounds again from the timeline
 * time it happens at.
 */
export class SoundTimeline<Bus extends string> {
  private context: AudioContext | undefined;
  private readonly buffers = new Map<string, AudioBuffer>();
  private readonly buses = new Map<Bus, GainNode>();
  private readonly volumes = new Map<Bus, number>();
  private readonly sources = new Set<AudioBufferSourceNode>();
  // While playing: the timeline time and the context time it started at
  private anchor: { timeline: number; context: number; speed: number } | undefined;
  // The latest time told since the start. The output latency wavers, the timeline must not
  private told = 0;
  // The context time being heard at a frame, kept even
  private heard: { frame: number; context: number } | undefined;

  private contextOf(): AudioContext {
    return (this.context ??= new AudioContext());
  }

  private busOf(bus: Bus): GainNode {
    let node = this.buses.get(bus);
    if (!node) {
      const context = this.contextOf();
      node = context.createGain();
      node.gain.value = this.volume(bus);
      node.connect(context.destination);
      this.buses.set(bus, node);
    }
    return node;
  }

  /** Decodes a source's file; `data` is spent by it. */
  async load(source: string, data: ArrayBuffer): Promise<AudioBuffer> {
    const buffer = await this.contextOf().decodeAudioData(data);
    this.buffers.set(source, buffer);
    return buffer;
  }

  buffer(source: string): AudioBuffer | undefined {
    return this.buffers.get(source);
  }

  /** Linear; 1 = as recorded. */
  volume(bus: Bus): number {
    return this.volumes.get(bus) ?? 1;
  }

  setVolume(bus: Bus, volume: number): void {
    this.volumes.set(bus, volume);
    const node = this.buses.get(bus);
    if (node) node.gain.setTargetAtTime(volume, node.context.currentTime, VOLUME_SMOOTHING);
  }

  get playing(): boolean {
    return this.anchor !== undefined;
  }

  /**
   * Plays `sounds`, cued for the timeline being at `from`, the timeline running at `speed`
   * (which the pitch follows). Where the page may not make sound yet, as before the user's first
   * gesture, nothing plays and the clock tells no time: the timeline runs on its own.
   */
  play(sounds: readonly TimelineSound<Bus>[], from: number, speed = 1): void {
    this.stop();
    const context = this.contextOf();
    if (context.state !== 'running') {
      if (!navigator.userActivation.hasBeenActive) return;
      // The context's clock stands until it runs, and the timeline with it
      void context.resume();
    }
    this.anchor = { timeline: from, context: context.currentTime, speed };
    this.told = from;
    this.heard = undefined;
    this.add(sounds, from);
  }

  /** Has `sounds`, cued for the timeline being at `from`, join what plays. */
  add(sounds: readonly TimelineSound<Bus>[], from: number): void {
    const { anchor } = this;
    if (!anchor) return;
    const context = this.contextOf();
    const { speed } = anchor;
    const now = anchor.context + (from - anchor.timeline) / speed;
    for (const sound of sounds) {
      const buffer = this.buffers.get(sound.source);
      if (!buffer) continue;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = sound.speed * speed;
      const starts = now + sound.delay / speed;
      let out = this.busOf(sound.bus);
      if (sound.gains) {
        const gain = context.createGain();
        const first = from + sound.delay;
        gain.gain.setValueAtTime(gainAt(sound.gains, first), starts);
        for (const key of sound.gains) {
          if (key.time > first) {
            gain.gain.linearRampToValueAtTime(key.gain, now + (key.time - from) / speed);
          }
        }
        gain.connect(out);
        out = gain;
      }
      source.connect(out);
      source.onended = () => {
        this.sources.delete(source);
        source.disconnect();
        if (sound.gains) out.disconnect();
      };
      source.start(starts, sound.offset, sound.duration);
      this.sources.add(source);
    }
  }

  stop(): void {
    for (const source of this.sources) source.stop();
    this.sources.clear();
    this.anchor = undefined;
  }

  /** The timeline time being heard; undefined while not playing. */
  now(): number | undefined {
    const { anchor, context } = this;
    if (!anchor || !context) return undefined;
    // What is scheduled now is heard only after the output's latency (Safari does not tell it)
    const heard = this.evenly(context.currentTime - (context.outputLatency || 0), frameTime());
    this.told = Math.max(this.told, anchor.timeline + (heard - anchor.context) * anchor.speed);
    return this.told;
  }

  private evenly(context: number, frame: number): number {
    const last = this.heard;
    let even = context;
    // The sound card opening, its clock stands and then jumps back by a latency not told before:
    // there is nothing to run on from until it has played for a while
    if (last && context - this.anchor!.context > CLOCK_SLIP) {
      const passed = frame - last.frame;
      const off = context - (last.context + passed);
      if (Math.abs(off) < CLOCK_SLIP) {
        even = last.context + passed + off * (1 - Math.exp(-passed / CLOCK_SMOOTHING));
      }
    }
    this.heard = { frame, context: even };
    return even;
  }

  /** Stops, forgets every sound and closes the audio context. The volumes stay. */
  dispose(): void {
    this.stop();
    this.buffers.clear();
    this.buses.clear();
    void this.context?.close();
    this.context = undefined;
  }
}
