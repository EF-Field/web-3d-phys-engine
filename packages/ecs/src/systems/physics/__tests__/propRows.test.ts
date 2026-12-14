import { describe, expect, it } from 'vitest';
import { ROW_FLOATS } from '../props/protocol';
import { RowBlender, writeRows } from '../props/rows';

const rowsOf = (pose: number[], scale: number) => {
  const rows = new Float32Array(ROW_FLOATS);
  writeRows(rows, 0, pose, 0, scale);
  return rows;
};

describe('blending instance rows', () => {
  it('moves halfway, turns halfway the short way and keeps the rotation rigid', () => {
    const half = Math.SQRT1_2;
    // A quarter turn about y, the second written as its negated quaternion
    const from = rowsOf([0, 0, 0, 0, 0, 0, 1], 2);
    const to = rowsOf([2, 4, -6, 0, -half, 0, -half], 2);
    const out = new Float32Array(ROW_FLOATS);
    new RowBlender().blend(out, from, to, 0, 0.5);
    const angle = Math.PI / 8;
    const expected = rowsOf([1, 2, -3, 0, Math.sin(angle), 0, Math.cos(angle)], 2);
    for (let k = 0; k < ROW_FLOATS; k++) expect(out[k]).toBeCloseTo(expected[k], 5);
  });

  it('takes the target as it is when either end draws nothing', () => {
    const shown = rowsOf([1, 1, 1, 0, 0, 0, 1], 1);
    const gone = new Float32Array(ROW_FLOATS);
    const out = new Float32Array(ROW_FLOATS);
    const blender = new RowBlender();
    blender.blend(out, shown, gone, 0, 0.5);
    expect([...out]).toEqual([...gone]);
    blender.blend(out, gone, shown, 0, 0.5);
    expect([...out]).toEqual([...shown]);
  });
});
