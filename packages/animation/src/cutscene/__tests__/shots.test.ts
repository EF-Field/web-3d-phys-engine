import { describe, expect, it } from 'vitest';
import type { SequenceShare } from '../../sequence/evaluate';
import type { SequenceItem } from '../../sequence/types';
import { shotSharesAt } from '../evaluate';

const shot = (source: string, start: number, end: number, blendIn?: number): SequenceItem => ({
  source,
  start,
  in: 0,
  out: end - start,
  blendIn,
});

const sharesAt = (shots: SequenceItem[], t: number) => {
  const out: SequenceShare[] = [];
  shotSharesAt(shots, t, out);
  return out.map(({ item, weight }) => [item.source, weight]);
};

describe('shotSharesAt', () => {
  it('cuts, and blends over the shot before, which plays on', () => {
    const shots = [shot('a', 0, 2), shot('b', 2, 4), shot('c', 4, 6, 1)];
    expect(sharesAt(shots, 1.99)).toEqual([['a', 1]]);
    expect(sharesAt(shots, 2)).toEqual([['b', 1]]);
    expect(sharesAt(shots, 4.5)).toEqual([
      ['c', 0.5],
      ['b', 0.5],
    ]);
    expect(sharesAt(shots, 5)).toEqual([['c', 1]]);
  });

  it('leaves a gap, and a fade out of one, to the viewer; the last shot holds', () => {
    const shots = [shot('a', 1, 2), shot('b', 3, 4, 1)];
    expect(sharesAt(shots, 0.5)).toEqual([]);
    expect(sharesAt(shots, 2.5)).toEqual([]);
    expect(sharesAt(shots, 3.5)).toEqual([['b', 0.5]]);
    expect(sharesAt(shots, 9)).toEqual([['b', 1]]);
    expect(sharesAt([], 1)).toEqual([]);
  });

  it('goes back to a longer shot a shorter one was laid over', () => {
    const shots = [shot('long', 0, 5), shot('insert', 1, 2)];
    expect(sharesAt(shots, 1.5)).toEqual([['insert', 1]]);
    expect(sharesAt(shots, 3)).toEqual([['long', 1]]);
    expect(sharesAt(shots, 6)).toEqual([['long', 1]]);
  });
});
