import { describe, expect, it } from 'vitest';
import { rowSlots } from '../lineup';

describe('rowSlots', () => {
  it('centres a row of widths with a gap between each two', () => {
    expect(rowSlots([1, 2, 1], 0.5)).toEqual([-2, 0, 2]);
  });

  it('puts one alone on the centre and lays out none', () => {
    expect(rowSlots([0.8], 0.5)).toEqual([0]);
    expect(rowSlots([], 0.5)).toEqual([]);
  });
});
