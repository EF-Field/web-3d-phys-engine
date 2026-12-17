import { describe, expect, it } from 'vitest';
import { passTimes } from '../passTimes';

const ms = (...values: number[]) => new BigInt64Array(values.map((v) => BigInt(v * 1e6)));

describe('passTimes', () => {
  it('gives passes that follow each other their own spans', () => {
    const times = passTimes(['a', 'b'], ms(0, 3, 3, 8));
    expect([...times]).toEqual([
      ['a', 3],
      ['b', 5],
    ]);
  });

  it('counts a wait once, for the pass waited for', () => {
    // Three small passes begun while the long one shades
    const times = passTimes(['forward', 'bloom', 'bloom', 'bloom'], ms(0, 10, 1, 11, 1, 12, 1, 13));
    expect(times.get('forward')).toBe(10);
    expect(times.get('bloom')).toBe(3);
  });

  it('leaves out the time no pass ran', () => {
    const times = passTimes(['a', 'b'], ms(0, 2, 5, 6));
    expect(times.get('b')).toBe(1);
  });
});
