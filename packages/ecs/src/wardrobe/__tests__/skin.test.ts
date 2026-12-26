import { describe, expect, it } from 'vitest';
import { skinToneRatio } from '../skin';

describe('skinToneRatio', () => {
  it('is the wearer tone over the own tone, by channel', () => {
    const [r, g, b] = skinToneRatio([1, 0.5, 0.5], [0.5, 0.5, 1]);
    expect([r, g, b]).toEqual([2, 1, 0.5]);
  });

  it('leaves a skin of the wearer tone as it is', () => {
    expect(skinToneRatio([0.6, 0.4, 0.3], [0.6, 0.4, 0.3])).toEqual([1, 1, 1]);
  });
});
