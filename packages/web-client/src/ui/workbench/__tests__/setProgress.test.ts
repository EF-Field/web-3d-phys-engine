import { expect, it } from 'vitest';
import { setLoadFraction } from '../setProgress';

it('counts fetching and making ready as half each', () => {
  expect(setLoadFraction({ done: 0, total: 4, loadedBytes: 0, totalBytes: 100 })).toBe(0);
  expect(setLoadFraction({ done: 1, total: 4, loadedBytes: 100, totalBytes: 100 })).toBe(0.625);
  expect(setLoadFraction({ done: 4, total: 4, loadedBytes: 100, totalBytes: 100 })).toBe(1);
});

it('counts a set already here, or without files, as fetched', () => {
  expect(setLoadFraction({ done: 2, total: 4, loadedBytes: 0, totalBytes: 0 })).toBe(0.75);
  expect(setLoadFraction({ done: 0, total: 0, loadedBytes: 0, totalBytes: 0 })).toBe(1);
});
