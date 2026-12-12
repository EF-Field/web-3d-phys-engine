import { describe, expect, it } from 'vitest';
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
      1.2,
    );
    expect(push).toEqual({
      shape: { kind: 'box', center: [0.5, 0.5, -1], size: [1, 0.2, 0.4] },
      impulse: [3, 1, 0],
    });
  });

  it('gives a blast outward from its axis and a kick the momentum of its air', () => {
    const cylinder = { kind: 'cylinder' as const, base: [0, 2, 0] as [number, number, number] };
    const [blast, kick] = pushesOf(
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
        },
      ],
      placement,
      1.2,
    );
    expect(blast).toEqual({
      shape: { kind: 'cylinder', base: [0, 0, 0], radius: 2, height: 1 },
      outward: 16,
    });
    expect('impulse' in kick && kick.impulse[1]).toBeCloseTo(1.2 * Math.PI * 5, 9);
  });

  it('holds a draw as an attractor on its cylinder', () => {
    const [force] = forcesOf(
      [
        {
          move: 1,
          kind: 'draw',
          shape: { kind: 'cylinder', base: [10, 2, 0], radius: 30, height: 10 },
          speed: 6,
          seconds: 0.4,
        },
      ],
      placement,
    );
    expect(force).toEqual({ kind: 'attract', center: [1, 0, 0], radius: 3, height: 1, speed: 6 });
  });
});
