import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../../vec';
import { lob } from '../lob';

// Where a throw is after `time` under gravity alone
const after = (from: Vec3, v: Vec3, gravity: number, time: number): Vec3 => [
  from[0] + v[0] * time,
  from[1] + v[1] * time - 0.5 * gravity * time * time,
  from[2] + v[2] * time,
];

describe('a lob', () => {
  const cases: [string, Vec3, Vec3][] = [
    ['level', [3, 0, 8], [0, 0, 1]],
    ['down from the air', [3, 4, 8], [0, 0, 1]],
    ['up onto a ledge', [3, 0, 8], [0, 5, 1]],
  ];
  it.each(cases)('tops its rise over the higher end and lands on its target, %s', (_, from, to) => {
    const v = lob(from, to, 2, 9.81);
    const rising = v[1] / 9.81;
    const top = after(from, v, 9.81, rising)[1];
    expect(top).toBeCloseTo(Math.max(from[1], to[1]) + 2, 6);
    const landed = after(from, v, 9.81, rising + Math.sqrt((2 * (top - to[1])) / 9.81));
    landed.forEach((value, k) => expect(value).toBeCloseTo(to[k], 6));
  });

  it('throws straight up what is already over its target', () => {
    expect(lob([1, 0, 1], [1, 0, 1], 2, 9.81)).toEqual([0, Math.sqrt(2 * 9.81 * 2), 0]);
  });
});
