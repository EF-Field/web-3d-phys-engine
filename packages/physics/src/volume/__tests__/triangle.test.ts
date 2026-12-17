import { expect, it } from 'vitest';
import { closestOnTriangle } from '../triangle';

const A = [0, 0, 0];
const B = [2, 0, 0];
const C = [0, 2, 0];

it.each([
  ['over the face', [0.5, 0.5, 3], [0.5, 0.5, 0]],
  ['past a corner', [-1, -1, 1], [0, 0, 0]],
  ['past another', [4, -1, 0], [2, 0, 0]],
  ['beside an edge', [1, -2, 0], [1, 0, 0]],
  ['beside the far edge', [2, 2, 0], [1, 1, 0]],
])('finds the nearest point %s', (_, p, nearest) => {
  const out = [0, 0, 0];
  closestOnTriangle(out, p, A, B, C);
  nearest.forEach((value, k) => expect(out[k]).toBeCloseTo(value));
});

it('takes a triangle without an area as its edge', () => {
  const out = [0, 0, 0];
  closestOnTriangle(out, [1, 1, 0], A, B, B);
  expect(out).toEqual([1, 0, 0]);
});
