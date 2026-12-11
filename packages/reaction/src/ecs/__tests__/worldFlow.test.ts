import { describe, expect, it } from 'vitest';
import { pushesOf } from '../worldFlow';

describe('the momentum the scene gives the air', () => {
  const placement = { unit: 10, offset: [0, 2, 0] as [number, number, number] };

  it('lays a box in the reaction world’s metres and keeps its N·s', () => {
    const [push] = pushesOf(
      [{ shape: 'box', center: [5, 7, -10], size: [10, 2, 4], impulse: [3, 1, 0] }],
      placement,
    );
    expect(push.box.center).toEqual([0.5, 0.5, -1]);
    expect(push.box.size).toEqual([1, 0.2, 0.4]);
    expect(push.impulse).toEqual([3, 1, 0]);
  });

  it('gives a ring’s impulse outward all around, on the ground', () => {
    const pushes = pushesOf(
      [{ shape: 'ring', center: [0, 2, 0], radius: 20, height: 10, impulse: 16 }],
      placement,
    );
    let outward = 0;
    const net = [0, 0, 0];
    for (const { box, impulse } of pushes) {
      const away = Math.hypot(box.center[0], box.center[2]);
      outward += (impulse[0] * box.center[0] + impulse[2] * box.center[2]) / away;
      for (let k = 0; k < 3; k++) net[k] += impulse[k];
      expect(box.center[1] - box.size[1] / 2).toBeCloseTo(0, 9);
      expect(box.size[1]).toBeCloseTo(1, 9);
    }
    expect(outward).toBeCloseTo(16, 9);
    expect(Math.hypot(...net)).toBeLessThan(1e-9);
  });
});
