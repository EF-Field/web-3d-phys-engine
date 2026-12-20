import { describe, expect, it } from 'vitest';
import { lightShareAt, lineAt, screenAt, seenAt } from '../evaluate';
import { readCutscene } from '../read';
import type { Cutscene, CutsceneActor } from '../types';

const actor = (id: string, carrier?: string): CutsceneActor => ({
  id,
  kind: 'character',
  asset: id,
  place: { position: [0, 0, 0], yaw: 0 },
  placement: 'staged',
  ...(carrier ? { carriedBy: { actor: carrier, node: 'hand' } } : {}),
  body: [{ source: 'walk', start: 0, in: 0, out: 2 }],
  face: [],
  lip: [],
});

const cutscene = (patch: Partial<Cutscene> = {}): Cutscene => ({
  format: 1,
  id: 'test',
  name: 'Test',
  duration: 4,
  origin: { position: [0, 0, 0], yaw: 0 },
  actors: [actor('a'), actor('b', 'a')],
  shots: [{ source: 'cam', start: 0, in: 0, out: 4 }],
  sounds: [],
  lines: [],
  screen: [],
  ...patch,
});

describe('readCutscene', () => {
  it('takes one whose references hold, through JSON', () => {
    expect(readCutscene(JSON.parse(JSON.stringify(cutscene())))).toEqual(cutscene());
  });

  it('refuses another format, a missing carrier, a circle and a voice of no one', () => {
    expect(() => readCutscene({ ...cutscene(), format: 2 })).toThrow('format');
    expect(() => readCutscene(cutscene({ actors: [actor('b', 'a')] }))).toThrow('no actor: a');
    expect(() => readCutscene(cutscene({ actors: [actor('a', 'b'), actor('b', 'a')] }))).toThrow(
      'circle',
    );
    const voice = { source: 'v', start: 0, in: 0, out: 1, bus: 'voice' as const, actor: 'c' };
    expect(() => readCutscene(cutscene({ sounds: [voice] }))).toThrow('voice of no actor');
  });

  it('refuses a light listed twice and a dimmer that says nothing', () => {
    const key = { source: 'key' };
    expect(() => readCutscene(cutscene({ lights: [key, key] }))).toThrow('twice');
    const dimmer = { start: 0, sampleRate: 60, values: [] };
    expect(() => readCutscene(cutscene({ lights: [{ ...key, dimmer }] }))).toThrow('key');
  });

  it('refuses a cut that plays nothing', () => {
    const shots = [{ source: 'cam', start: 0, in: 2, out: 1 }];
    expect(() => readCutscene(cutscene({ shots }))).toThrow('cam');
  });
});

describe('a loop', () => {
  it('lies within the cutscene', () => {
    const ending = cutscene({ loop: { start: 3, duration: 1 } });
    expect(readCutscene(ending)).toBe(ending);
    for (const loop of [
      { start: 3, duration: 2 },
      { start: 3, duration: 0 },
      { start: -1, duration: 2 },
    ]) {
      expect(() => readCutscene(cutscene({ loop }))).toThrow('loop');
    }
  });
});

describe('the plain tracks', () => {
  it('holds a fade until the next one', () => {
    const black: [number, number, number] = [0, 0, 0];
    const cues: Cutscene['screen'] = [
      { kind: 'fade', start: 1, duration: 2, color: black, from: 0, to: 1 },
      { kind: 'fade', start: 5, duration: 0, color: black, from: 1, to: 0 },
      { kind: 'letterbox', start: 0, duration: 4, aspect: 2.35 },
    ];
    expect(screenAt(cues, 0.5)).toEqual({ fade: 0, color: black, aspect: 2.35 });
    expect(screenAt(cues, 2).fade).toBeCloseTo(0.5);
    expect(screenAt(cues, 4.5)).toEqual({ fade: 1, color: black, aspect: undefined });
    expect(screenAt(cues, 5).fade).toBe(0);
  });

  it('speaks the latest line, and shows an actor without spans throughout', () => {
    const lines = [
      { start: 0, duration: 3, text: { 'zh-CN': '一' } },
      { start: 2, duration: 1, text: { 'zh-CN': '二' } },
    ];
    expect(lineAt(lines, 2.5)).toBe(lines[1]);
    expect(lineAt(lines, 3)).toBeUndefined();
    expect(seenAt(undefined, 9)).toBe(true);
    expect(seenAt([{ start: 1, duration: 1 }], 2)).toBe(false);
  });
});

describe('lightShareAt', () => {
  it('is on in its spans, holding its dimmer outside its samples', () => {
    const dimmer = { start: 1, sampleRate: 2, values: [1, 0.5, 0] };
    const light = { source: 'key', visible: [{ start: 0, duration: 3 }], dimmer };
    expect([0, 1, 1.25, 1.5, 2.5, 3].map((t) => lightShareAt(light, t))).toEqual([
      1, 1, 0.75, 0.5, 0, 0,
    ]);
    expect(lightShareAt({ source: 'key' }, 9)).toBe(1);
  });
});
