import type { ReadonlyVec3 } from 'gl-matrix';
import { soundRandom } from './random';
import { type LaidSound, laySounds } from './events';
import type { SoundBank } from './SoundBank';
import { onSoundVolumes, soundVolume, type SoundKind } from './volumes';

// Seconds a volume takes most of the way to a new one, and a place to the next: no clicks
const SMOOTHING = 0.02;
// Seconds of fade a stop without one gets, for the same reason
const LEAST_FADE = 0.01;
// Seconds behind its time a sound is still begun at; later, it is left out
const MOST_LATE = 0.3;
// Bytes of decoded sound kept for the next time it is heard
const DECODED_BYTES = 64 * 1024 * 1024;
// Metres up to which a sound is as loud as recorded; from there on it falls with the distance
const NEAR = 8;
// Events posting events go no deeper
const DEPTH = 4;

interface Decoded {
  buffer: Promise<AudioBuffer | undefined>;
  bytes: number;
}

/** Plays sound events in the world, heard from where the listener is. */
export class SoundPlayer {
  private context: AudioContext | undefined;
  private readonly buses = new Map<SoundKind, GainNode>();
  // Most recently used last
  private readonly decoded = new Map<SoundBank, Map<string, Decoded>>();
  private readonly recent = new Set<Decoded>();
  private decodedBytes = 0;
  private readonly emitters = new Set<SoundEmitter>();
  private held = false;
  private readonly unsubscribe = onSoundVolumes(() => {
    for (const [kind, { gain, context }] of this.buses) {
      gain.setTargetAtTime(soundVolume(kind), context.currentTime, SMOOTHING);
    }
  });
  private readonly onVisibility = () => this.run();

  constructor() {
    globalThis.document?.addEventListener('visibilitychange', this.onVisibility);
  }

  /** Where sound can be made: undefined before the user's first gesture. */
  output(): AudioContext | undefined {
    if (!this.context) {
      if (!globalThis.navigator?.userActivation?.hasBeenActive) return undefined;
      this.context = new AudioContext();
      this.run();
    }
    return this.context;
  }

  /** Holds every sound where it is, or lets them go on. */
  hold(held: boolean): void {
    if (held === this.held) return;
    this.held = held;
    this.run();
  }

  private run(): void {
    const { context } = this;
    if (!context || context.state === 'closed') return;
    // The page hidden, no frame is made and nothing would stop what plays
    if (this.held || globalThis.document?.hidden) void context.suspend();
    else void context.resume();
  }

  bus(kind: SoundKind): GainNode {
    let bus = this.buses.get(kind);
    if (!bus) {
      bus = this.context!.createGain();
      bus.gain.value = soundVolume(kind);
      bus.connect(this.context!.destination);
      this.buses.set(kind, bus);
    }
    return bus;
  }

  /** The listener's place and the ways it looks and stands up, in the world. */
  listen(position: ReadonlyVec3, forward: ReadonlyVec3, up: ReadonlyVec3): void {
    const { context } = this;
    if (!context) return;
    const { listener, currentTime } = context;
    // Firefox has no parameters here
    if (!listener.positionX) {
      listener.setPosition(position[0], position[1], position[2]);
      listener.setOrientation(forward[0], forward[1], forward[2], up[0], up[1], up[2]);
      return;
    }
    place([listener.positionX, listener.positionY, listener.positionZ], position, currentTime);
    place([listener.forwardX, listener.forwardY, listener.forwardZ], forward, currentTime);
    place([listener.upX, listener.upY, listener.upZ], up, currentTime);
  }

  /** A place sounds come from. */
  emitter(): SoundEmitter {
    const emitter = new SoundEmitter(this, () => this.emitters.delete(emitter));
    this.emitters.add(emitter);
    return emitter;
  }

  stopEverywhere(events: readonly string[], delay: number, fade: number): void {
    for (const emitter of this.emitters) emitter.stop(events, delay, fade);
  }

  decode(bank: SoundBank, file: string): Promise<AudioBuffer | undefined> {
    let files = this.decoded.get(bank);
    if (!files) this.decoded.set(bank, (files = new Map()));
    let entry = files.get(file);
    if (!entry) {
      const own: Decoded = { buffer: this.decodeFile(bank, file), bytes: 0 };
      files.set(file, own);
      entry = own;
      void own.buffer.then((buffer) => {
        if (!buffer) return;
        own.bytes = 4 * buffer.length * buffer.numberOfChannels;
        this.decodedBytes += own.bytes;
        this.forget();
      });
    }
    this.recent.delete(entry);
    this.recent.add(entry);
    return entry.buffer;
  }

  private async decodeFile(bank: SoundBank, file: string): Promise<AudioBuffer | undefined> {
    const bytes = await bank.read(file);
    if (!bytes || !this.context) return undefined;
    try {
      // A copy: decoding spends what it is given
      return await this.context.decodeAudioData(bytes.slice().buffer);
    } catch (error) {
      console.warn(`${bank.name}: sound ${file} cannot be decoded`, error);
      return undefined;
    }
  }

  private forget(): void {
    for (const entry of this.recent) {
      if (this.decodedBytes <= DECODED_BYTES) return;
      if (entry.bytes === 0) continue;
      this.recent.delete(entry);
      this.decodedBytes -= entry.bytes;
      for (const [bank, files] of this.decoded) {
        for (const [file, kept] of files) if (kept === entry) files.delete(file);
        if (files.size === 0) this.decoded.delete(bank);
      }
    }
  }

  dispose(): void {
    this.unsubscribe();
    globalThis.document?.removeEventListener('visibilitychange', this.onVisibility);
    for (const emitter of this.emitters) emitter.release(0);
    this.emitters.clear();
    this.decoded.clear();
    this.recent.clear();
    this.buses.clear();
    void this.context?.close();
    this.context = undefined;
  }
}

function place(
  params: readonly [AudioParam, AudioParam, AudioParam],
  value: ReadonlyVec3,
  now: number,
): void {
  params.forEach((param, axis) => param.setTargetAtTime(value[axis], now, SMOOTHING));
}

export interface SoundPost {
  bank: SoundBank;
  event: string;
  kind: SoundKind;
  // Seconds ago it was due
  late: number;
}

/** One thing in the world that makes sounds. What it plays goes where it goes. */
export class SoundEmitter {
  // One to each kind it has made, as those go through their own volumes
  private readonly panners = new Map<SoundKind, PannerNode>();
  private readonly postings = new Set<SoundPosting>();
  private readonly switches = new Map<string, string>();
  private readonly at: [number, number, number] = [0, 0, 0];
  private unit = 1;
  private released = false;

  constructor(
    private readonly player: SoundPlayer,
    private readonly gone: () => void,
  ) {}

  /** Whether anything it was posted is still to be heard. */
  get sounding(): boolean {
    return this.postings.size > 0;
  }

  /** Puts it at `position` in the world, `unit` world units a metre. */
  move(position: ReadonlyVec3, unit: number): void {
    this.at[0] = position[0];
    this.at[1] = position[1];
    this.at[2] = position[2];
    this.unit = unit;
    for (const { positionX, positionY, positionZ, context } of this.panners.values()) {
      place([positionX, positionY, positionZ], position, context.currentTime);
    }
  }

  /** Posts an event; undefined where it makes no sound. */
  post(post: SoundPost): SoundPosting | undefined {
    const context = this.player.output();
    if (!context) return undefined;
    const posting = new SoundPosting(post.event, context, this.output(context, post.kind), () => {
      this.postings.delete(posting);
      this.settle();
    });
    this.act(post, posting, -post.late, 0);
    if (posting.done) return undefined;
    this.postings.add(posting);
    return posting;
  }

  private act(post: SoundPost, posting: SoundPosting, at: number, depth: number): void {
    const { bank, event } = post;
    for (const action of bank.events[event] ?? []) {
      switch (action.kind) {
        case 'play': {
          const laid = laySounds(action.play, at + (action.delay ?? 0), {
            switches: this.switches,
            memory: bank.memory,
            random: soundRandom,
          });
          posting.play(laid, this.player, bank, action.fade ?? 0);
          break;
        }
        case 'post':
          if (depth >= DEPTH) break;
          for (const name of action.events) {
            this.act({ ...post, event: name }, posting, at + (action.delay ?? 0), depth + 1);
          }
          break;
        case 'stop': {
          const delay = Math.max(0, at + (action.delay ?? 0));
          if (action.everywhere) {
            this.player.stopEverywhere(action.events, delay, action.fade ?? 0);
          } else this.stop(action.events, delay, action.fade ?? 0);
          break;
        }
        case 'set':
          this.switches.set(action.group, action.value);
          break;
      }
    }
  }

  private output(context: AudioContext, kind: SoundKind): PannerNode {
    let panner = this.panners.get(kind);
    if (!panner) {
      panner = new PannerNode(context, {
        panningModel: 'equalpower',
        distanceModel: 'inverse',
        refDistance: NEAR * this.unit,
        positionX: this.at[0],
        positionY: this.at[1],
        positionZ: this.at[2],
      });
      panner.connect(this.player.bus(kind));
      this.panners.set(kind, panner);
    }
    return panner;
  }

  stop(events: readonly string[], delay: number, fade: number): void {
    for (const posting of this.postings) {
      if (events.includes(posting.event)) posting.stop(fade, delay);
    }
  }

  /** It is gone from the world: what has no end stops, the rest is heard out where it was. */
  release(fade: number): void {
    this.released = true;
    for (const posting of this.postings) if (posting.endless) posting.stop(fade);
    this.settle();
  }

  private settle(): void {
    if (!this.released || this.sounding) return;
    for (const panner of this.panners.values()) panner.disconnect();
    this.panners.clear();
    this.gone();
  }
}

/** The sounds one posted event plays. */
export class SoundPosting {
  // Sounds to come or playing; `sources`, those playing or laid
  private left = 0;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private latest: { buffer: AudioBuffer; at: number; rate: number } | undefined;
  private readonly outs: GainNode[] = [];
  private stopped = false;
  endless = false;

  constructor(
    readonly event: string,
    private readonly context: AudioContext,
    private readonly output: AudioNode,
    private readonly onDone: () => void,
  ) {}

  get done(): boolean {
    return this.left === 0;
  }

  /** The sound begun last and the second of it being heard; undefined before the first. */
  heard(): { buffer: AudioBuffer; time: number } | undefined {
    if (!this.latest || this.sources.size === 0) return undefined;
    const { buffer, at, rate } = this.latest;
    return { buffer, time: (this.context.currentTime - at) * rate };
  }

  play(laid: readonly LaidSound[], player: SoundPlayer, bank: SoundBank, fade: number): void {
    const now = this.context.currentTime;
    const due = laid.filter((sound) => sound.at > -MOST_LATE || sound.lasts === Infinity);
    if (due.length === 0) return;
    const out = this.out(fade);
    for (const sound of due) {
      this.left++;
      this.endless ||= sound.lasts === Infinity;
      void player.decode(bank, sound.file).then((buffer) => {
        const { currentTime } = this.context;
        const starts = now + sound.at;
        const late = currentTime - starts > MOST_LATE && sound.lasts !== Infinity;
        if (!buffer || this.stopped || late) return this.ended();
        this.start(sound, buffer, Math.max(starts, currentTime), out);
      });
    }
  }

  private out(fade: number): GainNode {
    const gain = this.context.createGain();
    if (fade > 0) {
      const { currentTime } = this.context;
      gain.gain.setValueAtTime(0, currentTime);
      gain.gain.linearRampToValueAtTime(1, currentTime + fade);
    }
    gain.connect(this.output);
    this.outs.push(gain);
    return gain;
  }

  private start(sound: LaidSound, buffer: AudioBuffer, at: number, out: GainNode): void {
    const { context } = this;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = sound.rate;
    if (sound.loop) {
      source.loop = true;
      source.loopStart = sound.loop.start;
      source.loopEnd = sound.loop.end;
    }
    const nodes: AudioNode[] = [source];
    for (const [type, frequency] of [
      ['lowpass', sound.lowPass],
      ['highpass', sound.highPass],
    ] as const) {
      if (frequency !== undefined) nodes.push(new BiquadFilterNode(context, { type, frequency }));
    }
    nodes.push(new GainNode(context, { gain: sound.gain }), out);
    for (let i = 1; i < nodes.length; i++) nodes[i - 1].connect(nodes[i]);
    source.onended = () => {
      this.sources.delete(source);
      nodes[nodes.length - 2].disconnect();
      this.ended();
    };
    source.start(at);
    this.latest = { buffer, at, rate: sound.rate };
    if (sound.loop && Number.isFinite(sound.lasts)) source.stop(at + sound.lasts);
    this.sources.add(source);
  }

  private ended(): void {
    this.left--;
    if (this.left > 0) return;
    for (const out of this.outs) out.disconnect();
    this.onDone();
  }

  stop(fade: number, delay = 0): void {
    if (this.stopped) return;
    this.stopped = true;
    const from = this.context.currentTime + delay;
    const ends = from + Math.max(fade, LEAST_FADE);
    for (const { gain } of this.outs) {
      gain.cancelScheduledValues(from);
      gain.setValueAtTime(gain.value, from);
      gain.linearRampToValueAtTime(0, ends);
    }
    for (const source of this.sources) source.stop(ends);
  }
}
