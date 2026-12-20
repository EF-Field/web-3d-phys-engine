import type { CutsceneSources } from '@animation/cutscene/sources';
import type { Cutscene, CutsceneSound } from '@animation/cutscene/types';
import type { FacialRig } from '@animation/facial/facial';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CutsceneAudio, cutsceneSounds, lipItems, soundGains, withSpeech } from '../CutsceneAudio';

// The Web Audio the player uses, its clock turned by hand
class FakeParam {
  value = 1;
  events: [string, number, number][] = [];
  setValueAtTime(value: number, time: number) {
    this.events.push(['set', value, time]);
  }
  linearRampToValueAtTime(value: number, time: number) {
    this.events.push(['ramp', value, time]);
  }
  setTargetAtTime(value: number) {
    this.value = value;
  }
}
class FakeNode {
  gain = new FakeParam();
  playbackRate = new FakeParam();
  buffer: unknown;
  to: unknown;
  started: number[] | undefined;
  stopped = false;
  constructor(readonly context: FakeContext) {}
  connect(to: unknown) {
    this.to = to;
  }
  disconnect() {}
  start(...args: number[]) {
    this.started = args;
  }
  stop() {
    this.stopped = true;
  }
}
class FakeContext {
  state = 'running';
  currentTime = 100;
  outputLatency = 0;
  destination = {};
  sources: FakeNode[] = [];
  gains: FakeNode[] = [];
  resume = vi.fn(() => Promise.resolve());
  close = () => Promise.resolve();
  createGain() {
    const node = new FakeNode(this);
    this.gains.push(node);
    return node;
  }
  createBufferSource() {
    const node = new FakeNode(this);
    this.sources.push(node);
    return node;
  }
  decodeAudioData(data: ArrayBuffer) {
    if (data.byteLength === 0) return Promise.reject(new Error('not a sound'));
    return Promise.resolve({ sampleRate: 48000, getChannelData: () => new Float32Array(4800) });
  }
}
let context: FakeContext;

const sound = (
  source: string,
  start: number,
  rest: Partial<CutsceneSound> = {},
): CutsceneSound => ({
  source,
  start,
  in: 0,
  out: 4,
  bus: 'effect',
  ...rest,
});
const actor = (id: string, lip: CutsceneSound[] = []) =>
  ({ id, lip, body: [], face: [] }) as unknown as Cutscene['actors'][number];
const cutscene = (sounds: CutsceneSound[], actors: Cutscene['actors'] = []) =>
  ({ id: 'test', duration: 20, sounds, actors }) as unknown as Cutscene;
const sources = {
  sound: (source: string) =>
    source === 'missing'
      ? undefined
      : Promise.resolve(new ArrayBuffer(source === 'broken' ? 0 : 8)),
} as unknown as CutsceneSources;

beforeEach(() => {
  vi.stubGlobal('AudioContext', function () {
    return (context = new FakeContext());
  });
  vi.stubGlobal('navigator', { userActivation: { hasBeenActive: true } });
});
afterEach(() => vi.unstubAllGlobals());

describe('what a cutscene sounds like at a time', () => {
  it('fades within the cut, fades too long for it meeting inside', () => {
    expect(soundGains(sound('s', 2))).toEqual([{ time: 2, gain: 1 }]);
    expect(soundGains(sound('s', 2, { gain: 0.5, fadeIn: 1, fadeOut: 2 }))).toEqual([
      { time: 2, gain: 0 },
      { time: 3, gain: 0.5 },
      { time: 4, gain: 0.5 },
      { time: 6, gain: 0 },
    ]);
    expect(soundGains(sound('s', 0, { fadeIn: 2, fadeOut: 6 }))).toEqual([
      { time: 0, gain: 0 },
      { time: 1, gain: 0.5 },
      { time: 4, gain: 0 },
    ]);
  });

  it('cues what is still to play', () => {
    const cues = cutsceneSounds([sound('a', 0), sound('b', 3, { in: 1, speed: 2 })], 3.5);
    expect(
      cues.map(({ source, delay, offset, duration }) => [source, delay, offset, duration]),
    ).toEqual([
      ['a', 0, 3.5, 0.5],
      ['b', 0, 2, 2],
    ]);
    expect(cutsceneSounds([sound('a', 0)], 4)).toEqual([]);
  });

  it('has a mouth follow its lip track, else its own voices', () => {
    const own = sound('v1', 0, { bus: 'voice', actor: 'a' });
    const scene = cutscene(
      [own, sound('v2', 5, { bus: 'voice', actor: 'b' }), sound('step', 0, { actor: 'a' })],
      [actor('a'), actor('b', [sound('lips', 5)])],
    );
    expect(lipItems(scene, 'a')).toEqual([own]);
    expect(lipItems(scene, 'b').map(({ source }) => source)).toEqual(['lips']);
  });
});

describe('a cutscene played', () => {
  const scene = cutscene([
    sound('a', 0, { bus: 'music', fadeIn: 2 }),
    sound('b', 3, { bus: 'voice' }),
  ]);
  const loaded = async () => {
    const audio = new CutsceneAudio();
    expect(await audio.load(scene, sources)).toEqual([]);
    return audio;
  };

  it('names the sounds that could not be had', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const audio = new CutsceneAudio();
    const broken = cutscene([sound('a', 0), sound('missing', 1), sound('broken', 2)]);
    expect(await audio.load(broken, sources)).toEqual(['missing', 'broken']);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('keeps the clock and the sounds together through a seek and a change of speed', async () => {
    const audio = await loaded();
    audio.play(scene, 1);
    const [a, b] = context.sources;
    expect(a.started).toEqual([100, 1, 3]);
    expect(b.started).toEqual([102, 0, 4]);
    // From half way up its fade
    expect((a.to as FakeNode).gain.events).toEqual([
      ['set', 0.5, 100],
      ['ramp', 1, 101],
    ]);
    context.currentTime = 101.5;
    expect(audio.now()).toBe(2.5);

    audio.play(scene, 3.5, 2);
    expect(a.stopped && b.stopped).toBe(true);
    const [, , a2, b2] = context.sources;
    expect(a2.started).toEqual([101.5, 3.5, 0.5]);
    expect(b2.started).toEqual([101.5, 0.5, 3.5]);
    expect(b2.playbackRate.value).toBe(2);
    // An hour of it: the timeline is the sound card's clock, whatever the frames did
    context.currentTime += 3600;
    expect(audio.now()).toBe(3.5 + 7200);

    audio.stop();
    expect(audio.now()).toBeUndefined();
  });

  it('goes round a loop without cutting off or repeating what rings on into it', async () => {
    const looped = {
      ...cutscene([sound('before', 1), sound('in', 3, { out: 1.5 }), sound('after', 5)]),
      loop: { start: 2, duration: 2 },
    };
    const audio = new CutsceneAudio();
    await audio.load(looped, sources);
    audio.play(looped, 0, 1, true);
    const started = () => context.sources.map(({ started }) => started);
    // The next round is laid ahead; what comes after the loop is not reached
    expect(started()).toEqual([
      [101, 0, 4],
      [103, 0, 1.5],
      [105, 0, 1.5],
    ]);
    context.currentTime = 104.1;
    expect(audio.now()).toBeCloseTo(4.1);
    expect(started()).toHaveLength(4);
    expect(context.sources[3].started![0]).toBeCloseTo(107);
    expect(context.sources.some(({ stopped }) => stopped)).toBe(false);

    // Gone on from in a later round, as after a pause: what still rings plays its rest
    audio.play(looped, 4.5, 1, true);
    expect(context.sources.slice(4).map(({ started }) => started!.slice(1))).toEqual([
      [3.5, 0.5],
      [0, 1.5],
      [0, 1.5],
    ]);
    // Sought past the loop, the rest plays out
    audio.play(looped, 4.5, 1, false);
    expect(context.sources.at(-1)!.started![0]).toBeCloseTo(104.6);
  });

  it('tells the time being heard, which never runs back', async () => {
    const audio = await loaded();
    audio.play(scene, 0);
    context.outputLatency = 0.2;
    context.currentTime += 0.1;
    expect(audio.now()).toBe(0);
    context.currentTime += 0.9;
    expect(audio.now()).toBeCloseTo(0.8);
    context.outputLatency = 0.4;
    expect(audio.now()).toBeCloseTo(0.8);
  });

  it('moves evenly with the frames, though the sound moves in blocks, and keeps to the sound', async () => {
    const audio = await loaded();
    let now = 0;
    vi.stubGlobal('document', {
      timeline: {
        get currentTime() {
          return now;
        },
      },
    });
    audio.play(scene, 0);
    const block = 256 / 44100;
    const told: number[] = [];
    for (let frame = 0; frame < 1200; frame++) {
      // The sound card runs a thousandth fast
      now = (frame * 1000) / 60;
      context.currentTime = 100 + Math.floor((now * 1.001) / 1000 / block) * block;
      told.push(audio.now()!);
    }
    const steps = told.slice(1).map((time, k) => time - told[k]);
    // Once the sound is under way
    for (const step of steps.slice(10)) expect(Math.abs(step - 1 / 60)).toBeLessThan(2e-4);
    expect(Math.abs(told.at(-1)! - (context.currentTime - 100))).toBeLessThan(block);
    // Held up for longer than it wavers, the time goes on from where the sound does
    now += 500;
    expect(audio.now()).toBeCloseTo(context.currentTime - 100, 1);
  });

  it('gives each bus its volume, kept from before anything played', async () => {
    const audio = await loaded();
    audio.setVolume('voice', 0.3);
    audio.play(scene, 0);
    const buses = context.gains.filter(({ to }) => to === context.destination);
    expect(buses.map(({ gain }) => gain.value)).toEqual([1, 0.3]);
    audio.setVolume('music', 0);
    expect(buses[0].gain.value).toBe(0);
  });

  it('leaves the timeline its own clock where there is nothing to hear', async () => {
    const audio = await loaded();
    audio.play(cutscene([]), 0);
    expect(audio.now()).toBeUndefined();
    context.state = 'suspended';
    audio.play(scene, 0);
    expect(context.resume).toHaveBeenCalledOnce();
    expect(audio.now()).toBe(0);
    vi.stubGlobal('navigator', { userActivation: { hasBeenActive: false } });
    audio.play(scene, 0);
    expect(audio.now()).toBeUndefined();
  });

  it('hears what a loaded voice says once', async () => {
    const audio = await loaded();
    expect(audio.speech('a')).toBe(audio.speech('a'));
    expect(audio.speech('nothing')).toBeUndefined();
  });

  it('speaks a loaded voice on the mouth of whoever has one, asking the sources for the rest', async () => {
    const audio = await loaded();
    const lips = { regions: new Set(), pausesBlink: false, add: () => {} };
    const facial = vi.fn(() => lips);
    const vowels = { a: 'a', i: 'i', u: 'u', e: 'e', o: 'o' };
    const rig = { ctrlIndex: new Map(), ctrlRegion: [] } as unknown as FacialRig;
    const heard = withSpeech({ ...sources, facial } as unknown as CutsceneSources, audio, (id) =>
      id === 'a' ? { rig, vowels } : undefined,
    );
    expect(heard.facial('a', 'b')).toBeDefined();
    expect(heard.facial('a', 'b')).toBe(heard.facial('a', 'b'));
    expect(heard.facial('prop', 'b')).toBeUndefined();
    expect(facial).not.toHaveBeenCalled();
    expect(heard.facial('a', 'lips/x.json')).toBe(lips);
  });
});
