import { vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { radiusOf } from '../../../components/physics/PropCluster';
import { PropPile } from '../../../components/physics/PropPile';
import { flightIn, STILL_AIR } from './flights';

const FLAT = [0, 0, 0, 1];
const LAYER = 0.01;
const CELL = 0.1;

// A pile with `count` props gathered into one cluster at the origin, standing on ground at 0,
// each arrived at a point spread evenly through the ball they make
function clustered(count: number) {
  const pile = new PropPile(count, CELL);
  const cluster = pile.gather([0, 0, 0], 0, 0);
  const size = radiusOf(count * CELL * CELL * LAYER);
  let seed = 1;
  const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  for (let i = 0; i < count; i++) {
    const rise = 2 * random() - 1;
    const flat = Math.sqrt(1 - rise * rise);
    const a = 2 * Math.PI * random();
    const r = size * Math.cbrt(random());
    pile.join(cluster, i, [Math.cos(a) * flat * r, rise * r, Math.sin(a) * flat * r], FLAT, LAYER);
  }
  return { pile, cluster };
}

// The heaps' volume: every prop's cell area times its layer, as each lies
function heapVolume(pile: PropPile): number {
  return pile.size * pile.volumeOf(LAYER);
}

// Runs the pile's flights until nothing flies or settles
function land(pile: PropPile): void {
  for (let step = 0; step < 600 && pile.airborne + pile.settling > 0; step++) {
    pile.advance(1 / 60, 9.8, STILL_AIR, () => {});
  }
}

describe('PropCluster', () => {
  it('holds its members loose volume as a ball, each inside it', () => {
    const { pile, cluster } = clustered(2000);
    const volume = 2000 * CELL * CELL * LAYER;
    expect(cluster.volume).toBeCloseTo(volume);
    expect(cluster.radius).toBeCloseTo(radiusOf(volume));
    pile.carry(cluster, () => {});
    let outside = 0;
    let inner = 0;
    for (let i = 0; i < 2000; i++) {
      const d = Math.hypot(pile.pose[i * 7], pile.pose[i * 7 + 1], pile.pose[i * 7 + 2]);
      if (d > cluster.radius + 1e-6) outside++;
      if (d < cluster.radius / 2) inner++;
    }
    expect(outside).toBe(0);
    // A ball's inner half radius holds an eighth of its volume
    expect(inner / 2000).toBeCloseTo(1 / 8, 1);
  });

  it('strips its outer shell and packs the rest back into a smaller whole ball', () => {
    const { pile, cluster } = clustered(1000);
    const radius = cluster.radius;
    pile.carry(cluster, () => {});
    const left = pile.strip(
      cluster,
      (_, inward) => inward < radius * 0.2,
      (out, offset) => out.set([0, 1, 0], offset),
      { individual: 0 },
      1,
    );
    // Outside 0.8 of the radius lies 1 - 0.8³ of the volume
    expect(left / 1000).toBeCloseTo(1 - 0.8 ** 3, 1);
    expect(cluster.members.length).toBe(1000 - left);
    expect(cluster.radius).toBeCloseTo(radiusOf((1000 - left) * CELL * CELL * LAYER));
    pile.carry(cluster, () => {});
    for (const index of cluster.members) {
      const p = pile.pose.subarray(index * 7, index * 7 + 3);
      expect(vec3.length(p as unknown as vec3)).toBeLessThanOrEqual(cluster.radius + 1e-6);
    }
    expect(pile.airborne).toBe(left);
  });

  it('falls into heaps of the same volume, standing as a cone', () => {
    const { pile, cluster } = clustered(3000);
    const volume = cluster.volume;
    cluster.position[1] = cluster.radius;
    pile.collapse(cluster, 0.2, 9.8);
    expect(pile.clusters).toHaveLength(0);
    land(pile);
    expect(pile.size).toBe(3000);
    expect(heapVolume(pile)).toBeCloseTo(volume);
    // A cone of that volume at the angle of repose (0.7) stands h = 0.7 r: V = π r³ 0.7 / 3
    const cone = Math.cbrt((3 * volume) / (Math.PI * 0.7)) * 0.7;
    const peak = pile.topAt(0.05, 0.05) ?? pile.topAt(-0.05, -0.05)!;
    expect(peak).toBeGreaterThan(cone * 0.5);
    expect(peak).toBeLessThan(cone * 1.6);
  });

  it('falls apart from where its members are, each settling into its place over its fall', () => {
    const { pile, cluster } = clustered(500);
    cluster.position[1] = cluster.radius;
    const before = new Map<number, number[]>();
    pile.carry(cluster, (index) =>
      before.set(index, [...pile.pose.subarray(index * 7, index * 7 + 3)]),
    );
    pile.collapse(cluster, 0.2, 9.8);
    // Counted in the heaps at once, but drawn where each was in the ball
    expect(pile.size).toBe(500);
    for (const [index, p] of before) {
      expect([...pile.pose.subarray(index * 7, index * 7 + 3)]).toEqual(p);
    }
    const top = [...before].reduce((a, b) => (b[1][1] > a[1][1] ? b : a))[0];
    const heights: number[] = [];
    for (let step = 0; step < 600 && pile.settling > 0; step++) {
      pile.advance(1 / 60, 9.8, STILL_AIR, () => {});
      heights.push(pile.pose[top * 7 + 1]);
    }
    expect(pile.settling).toBe(0);
    // The topmost member comes down over frames, never back up, and no faster than a fall
    expect(heights.length).toBeGreaterThan(5);
    for (let k = 1; k < heights.length; k++) expect(heights[k]).toBeLessThanOrEqual(heights[k - 1]);
    const drop = before.get(top)![1] - heights[heights.length - 1];
    expect(heights.length / 60).toBeGreaterThanOrEqual(Math.sqrt((2 * drop) / 9.8) - 1 / 60);
  });

  it('merges into the bigger one, keeping every member and the volume', () => {
    const pile = new PropPile(300, CELL);
    const big = pile.gather([0, 0, 0], 0, 0);
    const small = pile.gather([1, 0, 0], 0, 0);
    for (let i = 0; i < 200; i++) pile.join(big, i, [0, 1, 0], FLAT, LAYER);
    for (let i = 200; i < 300; i++) pile.join(small, i, [1, 1, 0], FLAT, LAYER);
    pile.merge(big, small);
    expect(pile.clusters).toEqual([big]);
    expect(big.members).toHaveLength(300);
    expect(big.volume).toBeCloseTo(300 * CELL * CELL * LAYER);
    expect(small.alive).toBe(false);
  });

  it('takes in the heaped props its ball lies over', () => {
    const pile = new PropPile(100, CELL);
    for (let i = 0; i < 50; i++) pile.add(i, [0.05, 0, 0.05], FLAT, LAYER);
    const cluster = pile.gather([0.05, 0.05, 0.05], 0, 0);
    for (let i = 50; i < 100; i++) pile.join(cluster, i, [0, 1, 0], FLAT, LAYER);
    const before = pile.size;
    const taken = pile.take(cluster);
    expect(taken).toBeGreaterThan(0);
    expect(pile.size).toBe(before - taken);
    expect(cluster.members).toHaveLength(50 + taken);
  });

  it('lands props thrown at it into it when their flight ends', () => {
    const pile = new PropPile(20, CELL);
    for (let i = 0; i < 20; i++) pile.add(i, [2 + (i % 4) * CELL, 0, 0], FLAT, LAYER);
    const cluster = pile.gather([0, 0, 0], 0, 0.5);
    pile.lift(
      [2, 0, 0],
      1,
      () => Infinity,
      (out, offset) => out.set([-4, 2.45, 0], offset),
      { individual: 0, into: cluster, arrive: 0.5 },
      1,
    );
    expect(pile.airborne).toBe(20);
    for (let step = 0; step < 40; step++) pile.advance(1 / 60, 9.8, STILL_AIR, () => {});
    expect(pile.airborne).toBe(0);
    expect(cluster.members).toHaveLength(20);
    expect(pile.size).toBe(0);
  });
});

describe('PropCluster gathering again', () => {
  it('catches the props of a cluster falling apart, on their way down, into the next one', () => {
    const pile = new PropPile(50, CELL);
    const first = pile.gather([0, 0, 0], 0, 0);
    for (let i = 0; i < 50; i++) pile.join(first, i, [0.01 * (i % 5), 0, 0], FLAT, LAYER);
    first.position[1] = 2;
    pile.collapse(first, 0.2, 9.8);
    pile.advance(1 / 60, 9.8, STILL_AIR, () => {});
    expect(pile.settling).toBe(50);
    const next = pile.gather([0, 0, 0], 0, 0.3);
    expect(pile.countIn([0, 0, 0], 1)).toBe(50);
    pile.lift(
      [0, 0, 0],
      1,
      () => Infinity,
      (out, offset) => out.set([0, 1.47, 0], offset),
      { individual: 0, into: next, arrive: 0.3 },
      1,
    );
    for (let step = 0; step < 20; step++) pile.advance(1 / 60, 9.8, STILL_AIR, () => {});
    expect(next.members).toHaveLength(50);
    expect(pile.size).toBe(0);
  });
});

describe('PropCluster streaming', () => {
  it('flows into another from its near side first when every member is aimed at it', () => {
    const { pile, cluster: from } = clustered(400);
    from.position[0] = 2;
    const into = pile.gather([0, 0, 0], 0, 1);
    const size = from.radius;
    const near: number[] = [];
    const far: number[] = [];
    pile.carry(from, (index) => {
      const x = pile.pose[index * 7];
      if (x < 2 - size / 2) near.push(index);
      if (x > 2 + size / 2) far.push(index);
    });
    const arrive = (p: ArrayLike<number>) => 0.25 + 0.25 * ((p[0] - (2 - size)) / (2 * size));
    pile.strip(
      from,
      () => true,
      (out, offset, p) => {
        const t = arrive(p);
        out.set([-p[0] / t, (0.5 - p[1] + 0.5 * 9.8 * t * t) / t, -p[2] / t], offset);
      },
      { individual: 0, into, arrive },
      1,
    );
    expect(from.members).toHaveLength(0);
    for (let step = 0; step < 21; step++) pile.advance(1 / 60, 9.8, STILL_AIR, () => {});
    const joined = new Set(into.members);
    expect(near.every((i) => joined.has(i))).toBe(true);
    expect(far.some((i) => joined.has(i))).toBe(false);
    for (let step = 0; step < 20; step++) pile.advance(1 / 60, 9.8, STILL_AIR, () => {});
    expect(into.members).toHaveLength(400);
  });
});
