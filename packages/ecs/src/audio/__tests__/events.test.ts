import { describe, expect, it } from 'vitest';
import { type LayContext, laySounds, type SoundNode } from '../events';

const sound = (file: string, more: object = {}): SoundNode => ({
  kind: 'sound',
  file,
  seconds: 1,
  ...more,
});

const context = (more: Partial<LayContext> = {}): LayContext => ({
  switches: new Map(),
  memory: new WeakMap(),
  random: Math.random,
  ...more,
});

const files = (node: SoundNode, on: LayContext) => laySounds(node, 0, on).map(({ file }) => file);

describe('laySounds', () => {
  it('waits out the delays it lies under and plays at the pitch and gain it draws', () => {
    const node: SoundNode = {
      kind: 'layer',
      delay: 0.5,
      items: [sound('a', { delay: 0.25, cents: 1200, gain: 0.5 }), sound('b')],
    };
    const [a, b] = laySounds(node, 1, context());
    expect(a).toMatchObject({ file: 'a', at: 1.75, rate: 2, gain: 0.5, lasts: 0.5 });
    expect(b).toMatchObject({ file: 'b', at: 1.5, rate: 1, gain: 1, lasts: 1 });
  });

  it('tells how long a loop lasts', () => {
    const [twice] = laySounds(sound('a', { rounds: 3, loop: [0.25, 0.75] }), 0, context());
    expect(twice).toMatchObject({ loop: { start: 0.25, end: 0.75 }, lasts: 2 });
    const [endless] = laySounds(sound('a', { rounds: 0 }), 0, context());
    expect(endless.lasts).toBe(Infinity);
  });

  it('does not repeat what a pick is to avoid', () => {
    const node: SoundNode = {
      kind: 'pick',
      order: 'random',
      avoid: 1,
      items: [sound('a'), sound('b'), sound('c')],
    };
    const on = context();
    let last = '';
    for (let i = 0; i < 60; i++) {
      const [file] = files(node, on);
      expect(file).not.toBe(last);
      last = file;
    }
  });

  it('plays each of a shuffle once before any comes again', () => {
    const node: SoundNode = {
      kind: 'pick',
      order: 'shuffle',
      items: [sound('a'), sound('b'), sound('c')],
    };
    const on = context();
    for (let round = 0; round < 10; round++) {
      const played = [0, 1, 2].flatMap(() => files(node, on));
      expect(played.sort()).toEqual(['a', 'b', 'c']);
    }
  });

  it('lays the rounds of a pick one after the other', () => {
    const node: SoundNode = {
      kind: 'pick',
      order: 'sequence',
      rounds: 2,
      items: [sound('a'), sound('b')],
    };
    expect(laySounds(node, 0, context()).map(({ file, at }) => [file, at])).toEqual([
      ['a', 0],
      ['b', 1],
      ['a', 2],
      ['b', 3],
    ]);
  });

  it('takes what its switch is set to, else the default', () => {
    const node: SoundNode = {
      kind: 'switch',
      group: 'g',
      start: 'none',
      cases: [
        { value: 'x', default: true, items: [sound('x')] },
        { value: 'y', default: false, items: [sound('y')] },
      ],
    };
    expect(files(node, context())).toEqual(['x']);
    expect(files(node, context({ switches: new Map([['g', 'y']]) }))).toEqual(['y']);
  });
});
