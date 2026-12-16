import { quat, vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { fillCells } from '../cells';
import { shardPattern } from '../pattern';
import type { ShardMesh, ShardPattern } from '../types';

// A closed box from `low` to `high`, carried by `node`
function box(
  low: readonly number[],
  high: readonly number[],
  node: number,
  color: [number, number, number] = [1, 1, 1],
): ShardMesh {
  const positions = new Float32Array(24);
  for (let i = 0; i < 8; i++) {
    for (let k = 0; k < 3; k++) positions[3 * i + k] = (i >> k) & 1 ? high[k] : low[k];
  }
  return {
    positions,
    uvs: new Float32Array(16),
    nodes: new Int32Array(8).fill(node),
    indices: Uint16Array.from(
      [
        [0, 1, 3, 0, 3, 2, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4],
        [2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 3, 7, 1, 7, 5],
      ].flat(),
    ),
    color,
  };
}

// Cuts what has `volume` m³ into about `count`
const into = (count: number, volume: number) => ({ size: Math.cbrt(volume / count), most: 1e6 });

const total = (values: Float32Array) => values.reduce((a, b) => a + b, 0);

function covers(pattern: ShardPattern, x: number, y: number, z: number, slack: number): boolean {
  const local = vec3.create();
  const turn = quat.create();
  for (let i = 0; i < pattern.count; i++) {
    const at = 3 * i;
    vec3.set(
      local,
      x - pattern.centers[at],
      y - pattern.centers[at + 1],
      z - pattern.centers[at + 2],
    );
    const r = pattern.rotations;
    quat.conjugate(turn, quat.set(turn, r[4 * i], r[4 * i + 1], r[4 * i + 2], r[4 * i + 3]));
    vec3.transformQuat(local, local, turn);
    if ([0, 1, 2].every((k) => Math.abs(local[k]) <= pattern.halfExtents[at + k] + slack)) {
      return true;
    }
  }
  return false;
}

describe('shardPattern', () => {
  // A T: a post with a bar across it
  const post = box([-0.1, 0, -0.1], [0.1, 1, 0.1], 3, [1, 0, 0]);
  const bar = box([-0.5, 1, -0.1], [0.5, 1.2, 0.1], 5, [0, 0, 1]);

  it.each([200, 1000, 4000])('cuts a solid into %i boxes of its volume', (count) => {
    const pattern = shardPattern([post, bar], [], into(count, 0.08));
    expect(pattern.count / count).toBeGreaterThan(0.85);
    expect(pattern.count / count).toBeLessThan(1.1);
    expect(total(pattern.volumes)).toBeGreaterThan(0.9 * 0.08);
    expect(total(pattern.volumes)).toBeLessThan(1.1 * 0.08);
    for (let i = 0; i < pattern.count; i++) {
      const [x, y, z] = pattern.halfExtents.subarray(3 * i, 3 * i + 3);
      expect(8 * x * y * z).toBeCloseTo(pattern.volumes[i], 6);
    }
  });

  it('keeps the outline: the solid is covered and nothing lies far out of it', () => {
    const pattern = shardPattern([post, bar], [], into(1000, 0.08));
    let covered = 0;
    let points = 0;
    for (let x = -0.475; x < 0.5; x += 0.05) {
      for (let y = 0.025; y < 1.2; y += 0.05) {
        for (let z = -0.075; z < 0.1; z += 0.05) {
          const inside = y > 1 || Math.abs(x) < 0.1;
          if (inside) {
            points++;
            if (covers(pattern, x, y, z, 0.005)) covered++;
          } else if (Math.abs(x) > 0.15 && y < 0.95) {
            expect(covers(pattern, x, y, z, 0)).toBe(false);
          }
        }
      }
    }
    expect(covered / points).toBeGreaterThan(0.9);
  });

  it('gives each shard the node and the colour of the surface near it', () => {
    const pattern = shardPattern([post, bar], [], into(500, 0.08));
    for (let i = 0; i < pattern.count; i++) {
      const y = pattern.centers[3 * i + 1];
      if (y < 0.85) {
        expect(pattern.nodes[i]).toBe(3);
        expect(pattern.colors[i]).toBe(0xff0000);
      } else if (y > 1.05 && Math.abs(pattern.centers[3 * i]) > 0.15) {
        expect(pattern.nodes[i]).toBe(5);
        expect(pattern.colors[i]).toBe(0x0000ff);
      }
    }
  });

  it('fills no cell that nothing joins to a surface', () => {
    // A small box open along its edges, by less than the coarse outline tells: the fine cells let
    // the outside in, the coarse ones close over its middle
    const [low, high, gap] = [0.302, 0.332, 0.006];
    const walls = [0, 1, 2].flatMap((k) =>
      [low, high].map((at) => {
        const from = [low + gap, low + gap, low + gap];
        const to = [high - gap, high - gap, high - gap];
        from[k] = at - 0.0005;
        to[k] = at + 0.0005;
        return box(from, to, 1);
      }),
    );
    const base = box([0, 0, 0], [1, 0.02, 0.1], 0);
    const cells = fillCells([base, ...walls], [], () => 100_000);
    expect(cells.count).toBeGreaterThan(10_000);
    expect(Math.min(...new Set(cells.nodes))).toBe(0);
  });

  it('reads the colour of a texture where the surface shows it', () => {
    const textured = { ...post, texture: 0, color: [1, 1, 1] as const };
    textured.uvs = new Float32Array(16).fill(0.75);
    const data = Uint8Array.from(
      [
        [9, 9, 9, 255, 9, 9, 9, 255],
        [9, 9, 9, 255, 200, 100, 50, 255],
      ].flat(),
    );
    const pattern = shardPattern([textured], [{ width: 2, height: 2, data }], into(200, 0.04));
    expect(new Set(pattern.colors)).toEqual(new Set([0xc86432]));
  });

  // Its cells lie in rows as far from one cluster as from the next
  it.each([100, 500, 1000, 2000])('cuts an even cube into %i boxes', (count) => {
    const cube = box([-0.5, -0.5, -0.5], [0.5, 0.5, 0.5], 0);
    const pattern = shardPattern([cube], [], into(count, 1));
    expect(pattern.count).toBeGreaterThan(0.8 * count);
    expect(total(pattern.volumes)).toBeCloseTo(1, 1);
  });

  it('cuts what is too large for the most into larger boxes', () => {
    expect(shardPattern([post, bar], [], { size: 0.005, most: 400 }).count).toBeLessThanOrEqual(
      400,
    );
  });

  it('is the same for the same model and count', () => {
    expect(shardPattern([post, bar], [], into(300, 0.08))).toEqual(
      shardPattern([post, bar], [], into(300, 0.08)),
    );
  });
});
