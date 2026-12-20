import { describe, expect, it } from 'vitest';
import type { AnimationClip } from '../../clip/types';
import { quat, vec3 } from 'gl-matrix';
import { rootFrameOf } from '../../locomotion/rootMotion';
import { itemTimeAt, SequenceRun, sharesAt, type SequenceShare } from '../evaluate';
import {
  audioCues,
  emptySequence,
  readSequence,
  sequenceDuration,
  TRACK_KINDS,
  writeSequence,
  type Sequence,
  type SequenceItem,
  type SequenceTrackKind,
} from '../types';

const clip = (name: string, duration: number): AnimationClip =>
  ({ name, channels: [], samplers: [], duration, events: [] }) as unknown as AnimationClip;

const clips = new Map([
  ['a', clip('a', 10)],
  ['b', clip('b', 10)],
]);

const track = (s: Sequence, kind: SequenceTrackKind) => s.tracks.find((t) => t.kind === kind)!;

function sequence(items: SequenceItem[]): Sequence {
  const s = emptySequence('s');
  s.tracks[0].items = items;
  return s;
}

const weights = (shares: SequenceShare[]) => shares.map((s) => [s.item.source, s.weight]);

describe('sequence evaluation', () => {
  const a: SequenceItem = { source: 'a', start: 0, in: 2, out: 6 };
  const b: SequenceItem = { source: 'b', start: 3, in: 0, out: 4, blendIn: 2 };

  it('plays a cut from its in point, held at its out point', () => {
    expect(itemTimeAt(a, 1)).toBe(3);
    expect(itemTimeAt(a, 9)).toBe(6);
    expect(itemTimeAt({ ...a, speed: 2 }, 1)).toBe(4);
    expect(itemTimeAt({ ...a, loop: true }, 5)).toBe(3);
  });

  it('fades an item in over the one before it, which plays on', () => {
    const shares: SequenceShare[] = [];
    sharesAt([a, b], 2, shares);
    expect(weights(shares)).toEqual([['a', 1]]);
    sharesAt([a, b], 4, shares);
    expect(weights(shares)).toEqual([
      ['b', 0.5],
      ['a', 0.5],
    ]);
    sharesAt([a, b], 5, shares);
    expect(weights(shares)).toEqual([['b', 1]]);
    // Before the first item, it holds its in point; in a gap, the last holds its out point
    sharesAt([b], 1, shares);
    expect(weights(shares)).toEqual([['b', 1]]);
  });

  it('gives the pose of a time alone, whatever was played before', () => {
    const run = new SequenceRun(sequence([a, b]), (source) => source);
    const source = (name: string) => clips.get(name);
    run.seek(4);
    const seeked = run.evaluate(source).map((c) => [c.clip.name, c.time, c.weight]);
    const played = new SequenceRun(sequence([a, b]), (s) => s);
    for (let k = 0; k < 40; k++) played.advance(0.1);
    expect(played.evaluate(source).map((c) => [c.clip.name, c.time, c.weight])).toEqual(
      seeked.map(([n, t, w]) => [
        n,
        expect.closeTo(t as number, 6),
        expect.closeTo(w as number, 6),
      ]),
    );
    expect(run.takeInertialization()).toBe(0);
    // At an even share the item that came in last is the one playing
    expect(run.current()?.clip.name).toBe('b');
  });

  it('wraps at the end when it loops, holds there when not', () => {
    const run = new SequenceRun(sequence([a, b]), (s) => s);
    expect(run.duration).toBe(7);
    run.advance(8);
    expect(run.time).toBeCloseTo(1);
    run.loop = false;
    run.advance(10);
    expect(run.time).toBe(7);
  });

  it('leaves the share of a source not baked yet to the rest', () => {
    const run = new SequenceRun(sequence([a, { ...b, source: 'missing' }]), (s) => s);
    run.seek(4);
    expect(run.evaluate((name) => clips.get(name)).map((c) => [c.clip.name, c.weight])).toEqual([
      ['a', 1],
    ]);
  });

  it('round-trips through its file', () => {
    const s = sequence([a, b]);
    expect(readSequence(writeSequence(s))).toEqual(s);
    // A file without a track of some kind gets an empty one
    expect(readSequence('{"format":1,"name":"x","tracks":[],"sources":[]}').tracks).toHaveLength(
      TRACK_KINDS.length,
    );
    expect(sequenceDuration(s)).toBe(7);
    expect(() => readSequence('{}')).toThrow();
  });

  it('starts a cut where the item before it left the character', () => {
    // Walks 1 m per second along x, turning nothing
    const walk = {
      ...clip('walk', 10),
      frame: {
        translation: {
          input: Float32Array.of(0, 10),
          output: Float32Array.of(0, 0, 0, 10, 0, 0),
          interpolation: 'LINEAR' as const,
        },
        rotation: {
          input: Float32Array.of(0),
          output: Float32Array.of(0, 0, 0, 1),
          interpolation: 'LINEAR' as const,
        },
      },
    } as AnimationClip;
    const run = new SequenceRun(
      sequence([
        { source: 'walk', start: 0, in: 0, out: 10 },
        { source: 'walk', start: 10, in: 2, out: 10 },
      ]),
      (s) => s,
    );
    const out = { translation: vec3.create(), rotation: quat.create() };
    const placed = (t: number) => {
      run.seek(t);
      return rootFrameOf(
        run.evaluate(() => walk),
        out,
      ).translation[0];
    };
    expect(placed(9.9)).toBeCloseTo(9.9);
    expect(placed(10)).toBeCloseTo(10);
    expect(placed(13)).toBeCloseTo(13);
  });

  it('stands a staged cut where its clip says, and goes back within the length it is given', () => {
    const linear = (output: number[]) => ({
      input: Float32Array.of(0, 10),
      output: Float32Array.from(output),
      interpolation: 'LINEAR' as const,
    });
    // Humanoid root motion, Unity's: from x = 1 on by 1 a second, in units of the human scale
    const motion = {
      translation: linear([1, 0, 0, 11, 0, 0]),
      rotation: linear([0, 0, 0, 1, 0, 0, 0, 1]),
    };
    const scene = { ...clip('scene', 10), humanoid: { motion } } as unknown as AnimationClip;
    const items: SequenceItem[] = [
      { source: 'scene', start: 0, in: 0, out: 2 },
      { source: 'scene', start: 2, in: 5, out: 7 },
    ];
    const out = { translation: vec3.create(), rotation: quat.create() };
    const standing = (placement: 'chained' | 'staged', t: number) => {
      const run = new SequenceRun(sequence(items), (s) => s, {
        placement,
        humanScale: 0.5,
        duration: 8,
      });
      run.seek(t);
      expect(run.time).toBe(t);
      return rootFrameOf(
        run.evaluate(() => scene),
        out,
      ).translation[0];
    };
    expect(standing('staged', 1)).toBeCloseTo(-1);
    expect(standing('staged', 2)).toBeCloseTo(-3);
    expect(standing('staged', 8)).toBeCloseTo(-4);
    expect(standing('chained', 1)).toBeCloseTo(-0.5);
    expect(standing('chained', 2)).toBeCloseTo(-1);
    expect(standing('chained', 3)).toBeCloseTo(-1.5);
  });

  it('follows a clock while it gives a time', () => {
    let now: number | undefined = 3;
    const run = new SequenceRun(sequence([a, b]), (s) => s);
    run.clock = () => now;
    run.advance(0.016);
    expect(run.time).toBe(3);
    now = undefined;
    run.advance(1);
    expect(run.time).toBe(4);
  });

  it('cues the sounds still to play from a time', () => {
    const s = sequence([]);
    track(s, 'audio').items = [
      { source: 'm', start: 1, in: 10, out: 70 },
      { source: 'n', start: 0, in: 0, out: 2 },
    ];
    expect(audioCues(s, 0)).toEqual([
      { source: 'm', delay: 1, offset: 10, duration: 60, speed: 1 },
      { source: 'n', delay: 0, offset: 0, duration: 2, speed: 1 },
    ]);
    expect(audioCues(s, 5)).toEqual([
      { source: 'm', delay: 0, offset: 14, duration: 56, speed: 1 },
    ]);
  });

  it('gives the view to the camera item whose cut is running, none in a gap', () => {
    const s = sequence([]);
    track(s, 'camera').items = [
      { source: 'c1', start: 0, in: 5, out: 7 },
      { source: 'c2', start: 4, in: 0, out: 1 },
    ];
    const run = new SequenceRun(s, (x) => x);
    const seen: string[] = [];
    run.cameraOf = (source) => (time, out) => {
      seen.push(`${source}@${time}`);
      out.fov = 1;
    };
    const out = { position: vec3.create(), rotation: quat.create(), fov: 0 };
    run.seek(1);
    expect(run.camera(out)).toBe(true);
    run.seek(3);
    expect(run.camera(out)).toBe(false);
    run.seek(4.5);
    expect(run.camera(out)).toBe(true);
    expect(seen).toEqual(['c1@6', 'c2@0.5']);
  });
});
