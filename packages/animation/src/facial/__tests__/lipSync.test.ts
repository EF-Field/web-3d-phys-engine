import { describe, expect, it } from 'vitest';
import { SequenceRun } from '../../sequence/evaluate';
import { emptySequence } from '../../sequence/types';
import type { FacialRegion, FacialRig } from '../facial';
import { analyzeSpeech, speechSampler, VOWELS, type SpeechTrack, type Vowel } from '../lipSync';

const RATE = 48000;

// A woman's vowels, measured (Peterson & Barney), which the analysis does not hold as such
const WOMAN: Record<Vowel, number[]> = {
  a: [850, 1220, 2810],
  i: [310, 2790, 3310],
  u: [370, 950, 2670],
  e: [550, 2200, 2990],
  o: [560, 900, 2710],
};

// A vowel by source and filter: the pulses of the voice through a resonance per formant
function vowel(formants: number[], seconds: number, pitch = 210): Float32Array {
  let out = new Float32Array(Math.round(seconds * RATE));
  for (let t = 0; t < out.length; t += RATE / pitch) out[Math.floor(t)] = 1;
  // What the throat and the lips make of a pulse together: the higher, the fainter
  for (let n = 1; n < out.length; n++) out[n] += 0.9 * out[n - 1];
  for (const hz of [...formants, 4100, 5200]) {
    const radius = Math.exp((-Math.PI * (60 + hz * 0.04)) / RATE);
    const b = 2 * radius * Math.cos((2 * Math.PI * hz) / RATE);
    const c = -radius * radius;
    const next = new Float32Array(out.length);
    for (let n = 0; n < out.length; n++) {
      next[n] = (1 - b - c) * out[n] + b * (next[n - 1] ?? 0) + c * (next[n - 2] ?? 0);
    }
    out = next;
  }
  const peak = out.reduce((a, x) => Math.max(a, Math.abs(x)), 0);
  return out.map((x) => (x / peak) * 0.5);
}

const silence = (seconds: number) => new Float32Array(Math.round(seconds * RATE));

function joined(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const at = (track: SpeechTrack, seconds: number) =>
  VOWELS.map((v) => track.weights[v][Math.round(seconds * track.rate)]);
const opening = (track: SpeechTrack, seconds: number) =>
  at(track, seconds).reduce((a, b) => a + b, 0);

describe('the vowels of a voice', () => {
  const spoken = joined(...VOWELS.flatMap((v) => [vowel(WOMAN[v], 0.4), silence(0.4)]));
  const track = analyzeSpeech(spoken, RATE);

  it.each(VOWELS.map((v, k) => [v, k] as const))('hears %s', (v, k) => {
    const weights = at(track, k * 0.8 + 0.2);
    expect(VOWELS[weights.indexOf(Math.max(...weights))]).toBe(v);
    expect(weights[k]).toBeGreaterThan(0.5);
  });

  it('shuts the mouth in the silences', () => {
    VOWELS.forEach((_, k) => expect(opening(track, k * 0.8 + 0.6)).toBeLessThan(0.01));
  });

  it('opens the mouth less for a quieter voice, and never past whole', () => {
    const loud = vowel(WOMAN.a, 0.5);
    const two = analyzeSpeech(
      joined(
        loud,
        loud.map((x) => x * 0.1),
      ),
      RATE,
    );
    expect(opening(two, 0.25)).toBeCloseTo(1, 1);
    expect(opening(two, 0.75)).toBeLessThan(0.7);
    expect(opening(two, 0.75)).toBeGreaterThan(0.1);
  });

  it('keeps shut for silence, for a hiss and for nothing at all', () => {
    let seed = 1;
    const hiss = silence(0.5).map(() => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647 - 0.5;
    });
    for (const sound of [silence(0.5), hiss, new Float32Array(0)]) {
      const { weights } = analyzeSpeech(sound, RATE);
      for (const v of VOWELS) expect(Math.max(...weights[v])).toBeLessThan(0.05);
    }
  });
});

describe('a voice on a face rig', () => {
  const ctrls: [string, FacialRegion][] = [
    ['eye', 'eyeL'],
    ['smile', 'mouth'],
    ['mouth_a', 'mouth'],
    ['mouth_i', 'mouth'],
  ];
  const rig = {
    ctrlIndex: new Map(ctrls.map(([name], k) => [name, k])),
    ctrlRegion: ctrls.map(([, region]) => region),
  } as unknown as FacialRig;
  const names = { a: 'mouth_a', i: 'mouth_i', u: 'missing', e: 'missing', o: 'missing' };
  const none = new Float32Array(3);
  const track: SpeechTrack = {
    rate: 10,
    weights: { a: Float32Array.of(0, 0.6, 0), i: none, u: none, e: none, o: none },
  };
  const pose = Float32Array.of(1, 1, 0, 0);

  it('takes the mouth from the face as far as it opens it, and gives it back', () => {
    const sequence = emptySequence();
    sequence.tracks.find(({ kind }) => kind === 'lip')!.items = [
      { source: 'voice', start: 1, in: 0, out: 0.3 },
    ];
    const run = new SequenceRun(sequence, (source) => source);
    run.facialOf = () => speechSampler(track, names, rig);
    const said = (time: number) => {
      run.time = time;
      const out = pose.slice();
      const face = run.facial(rig, pose, out)!;
      return { ...face, weights: [...out].map((x) => Math.round(x * 100) / 100) };
    };
    expect(said(1)).toMatchObject({ pausesBlink: false, weights: [1, 1, 0, 0] });
    expect(said(1).lips?.share).toBe(0);
    expect(said(1.1).lips?.share).toBeCloseTo(0.6);
    expect([...said(1.1).lips!.weights]).toEqual([0, 0, 1, 0]);
    expect(said(1.05).weights).toEqual([1, 0.7, 0.3, 0]);
    expect(said(1.1).weights).toEqual([1, 0.4, 0.6, 0]);
    expect(said(1.25).weights).toEqual([1, 1, 0, 0]);
  });
});
