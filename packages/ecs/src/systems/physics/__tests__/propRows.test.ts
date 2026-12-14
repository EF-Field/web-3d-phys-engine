import { describe, expect, it } from 'vitest';
import { ROW_FLOATS } from '../props/protocol';
import { blendPose, POSE_FLOATS, readPose, writeRows } from '../props/rows';

const rowsOf = (pose: ArrayLike<number>, scale: number) => {
  const rows = new Float32Array(ROW_FLOATS);
  writeRows(rows, 0, pose, 0, scale);
  return rows;
};
const poseOf = (rows: Float32Array) => {
  const pose = new Float32Array(POSE_FLOATS);
  readPose(rows, 0, pose, 0);
  return pose;
};

describe('blending drawn poses', () => {
  it('reads back the pose rows were written with', () => {
    const half = Math.SQRT1_2;
    const rows = rowsOf([2, 4, -6, 0, half, 0, half], 3);
    const pose = poseOf(rows);
    const again = rowsOf(pose, pose[7]);
    expect(pose[7]).toBeCloseTo(3, 5);
    for (let k = 0; k < ROW_FLOATS; k++) expect(again[k]).toBeCloseTo(rows[k], 5);
  });

  it('moves halfway, turns halfway the short way and keeps the rotation rigid', () => {
    const half = Math.SQRT1_2;
    // A quarter turn about y, the second written as its negated quaternion
    const from = poseOf(rowsOf([0, 0, 0, 0, 0, 0, 1], 2));
    const to = new Float32Array([2, 4, -6, 0, -half, 0, -half, 2]);
    const out = new Float32Array(POSE_FLOATS);
    blendPose(out, from, to, 0, 0.5);
    const angle = Math.PI / 8;
    const expected = rowsOf([1, 2, -3, 0, Math.sin(angle), 0, Math.cos(angle)], 2);
    const drawn = rowsOf(out, out[7]);
    for (let k = 0; k < ROW_FLOATS; k++) expect(drawn[k]).toBeCloseTo(expected[k], 5);
  });

  it('takes the target as it is when either end draws nothing', () => {
    const shown = poseOf(rowsOf([1, 1, 1, 0, 0, 0, 1], 1));
    const gone = poseOf(new Float32Array(ROW_FLOATS));
    expect(gone[7]).toBe(0);
    const out = new Float32Array(POSE_FLOATS);
    blendPose(out, shown, gone, 0, 0.5);
    expect([...out]).toEqual([...gone]);
    expect([...rowsOf(out, out[7])].every((value) => value === 0)).toBe(true);
    blendPose(out, gone, shown, 0, 0.5);
    expect([...out]).toEqual([...shown]);
  });
});
