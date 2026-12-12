import { describe, expect, it } from 'vitest';
import type { Physics } from '@physics';
import { forcesOf, pushesOf } from '../worldFlow';

describe('what the scene’s casts do to the air', () => {
  const placement = { unit: 10, offset: [0, 2, 0] as [number, number, number] };

  it('lays a push in the reaction world’s metres and keeps its N·s', () => {
    const [push] = pushesOf(
      [
        {
          serial: 1,
          kind: 'push',
          shape: { kind: 'box', center: [5, 7, -10], size: [10, 2, 4] },
          impulse: [3, 1, 0],
        },
      ],
      placement,
    );
    expect(push).toEqual({
      shape: { kind: 'box', center: [0.5, 0.5, -1], size: [1, 0.2, 0.4] },
      impulse: [3, 1, 0],
    });
  });

  it('gives a blast outward from its axis, and leaves a body force to what it reaches', () => {
    const cylinder = { kind: 'cylinder' as const, base: [0, 2, 0] as [number, number, number] };
    const pushes = pushesOf(
      [
        {
          serial: 1,
          kind: 'blast',
          shape: { ...cylinder, radius: 20, height: 10 },
          impulse: 16,
          speed: 4,
        },
        {
          serial: 2,
          kind: 'kick',
          shape: { ...cylinder, radius: 10, height: 10 },
          velocity: [0, 5, 0],
          spread: 0,
          ballistic: false,
        },
        {
          serial: 3,
          kind: 'pull',
          shape: { ...cylinder, radius: 30, height: 10 },
          speed: 6,
          seconds: 0.4,
        },
      ],
      placement,
    );
    expect(pushes).toEqual([
      { shape: { kind: 'cylinder', base: [0, 0, 0], radius: 2, height: 1 }, outward: 16 },
    ]);
  });

  it('damps the air within a force field, and leaves its acceleration to the props', () => {
    const shape: Physics.Volume.Cylinder = {
      kind: 'cylinder',
      base: [10, 2, 0],
      radius: 30,
      height: 10,
    };
    expect(forcesOf([{ shape, damping: 4 }], placement)).toEqual([
      { kind: 'damp', shape: { kind: 'cylinder', base: [1, 0, 0], radius: 3, height: 1 }, rate: 4 },
    ]);
    expect(forcesOf([{ shape, damping: 0 }], placement)).toEqual([]);
  });
});
