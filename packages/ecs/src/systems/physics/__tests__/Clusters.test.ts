import { vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { type PropCluster, radiusOf } from '../props/modules/cluster/PropCluster';
import { STILL_AIR } from './flights';
import { moduleField } from './moduleView';

const FLAT = [0, 0, 0, 1];
const LAYER = 0.01;
const CELL = 0.1;

const field = (count: number) => moduleField(count, CELL, LAYER);
type Field = ReturnType<typeof field>;

// Modules with `count` props gathered into one cluster at the origin, standing on ground at 0,
// each arrived at a point spread evenly through the ball they make
function clustered(count: number) {
  const modules = field(count);
  const cluster = modules.clusters.gatherAt([0, 0, 0], 0, 0);
  const size = radiusOf(count * CELL * CELL * LAYER);
  let seed = 1;
  const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  for (let i = 0; i < count; i++) {
    const rise = 2 * random() - 1;
    const flat = Math.sqrt(1 - rise * rise);
    const a = 2 * Math.PI * random();
    const r = size * Math.cbrt(random());
    gathered(modules, cluster, i, [Math.cos(a) * flat * r, rise * r, Math.sin(a) * flat * r]);
  }
  seated(modules, cluster);
  return { ...modules, cluster, modules };
}

// Takes a prop into a cluster from `position`
function gathered(
  { rows, clusters }: Field,
  cluster: PropCluster,
  index: number,
  position: [number, number, number],
): void {
  rows.enter(index, position, FLAT);
  clusters.join(cluster, index, position, FLAT);
}

// Moves every member of a cluster on its way to its slot all the way there
function seated(modules: Field, cluster: PropCluster): void {
  modules.clusters.seat(cluster, 1, 1e9, Infinity, undefined);
  expect(cluster.moving).toHaveLength(0);
}

// The heaps' volume: every prop's cell area times its layer, as each lies
function heapVolume(modules: Field): number {
  return modules.heap.size * modules.rows.volumeOf(LAYER);
}

// Runs the heaps' settling and the flights until nothing flies or settles
function land(modules: Field): void {
  const { heap, flight } = modules;
  for (let step = 0; step < 600 && flight.size + heap.settling > 0; step++) advance(modules);
}

function advance({ rows, heap, flight }: Field): void {
  rows.time += 1 / 60;
  heap.settleOn(() => {});
  flight.advance(1 / 60, STILL_AIR, () => {});
}

describe('PropCluster', () => {
  it('holds its members loose volume as a ball, each inside it', () => {
    const { rows, heap, flight, clusters, cluster, modules } = clustered(2000);
    const volume = 2000 * CELL * CELL * LAYER;
    expect(cluster.volume).toBeCloseTo(volume);
    expect(cluster.radius).toBeCloseTo(radiusOf(volume));
    clusters.carry(cluster, () => {});
    let outside = 0;
    let inner = 0;
    for (let i = 0; i < 2000; i++) {
      const d = Math.hypot(rows.pose[i * 7], rows.pose[i * 7 + 1], rows.pose[i * 7 + 2]);
      if (d > cluster.radius + 1e-6) outside++;
      if (d < cluster.radius / 2) inner++;
    }
    expect(outside).toBe(0);
    // A ball's inner half radius holds an eighth of its volume
    expect(inner / 2000).toBeCloseTo(1 / 8, 1);
  });

  it('closes a cut through it from beside the cut: what fills it comes from the slots near', () => {
    const count = 20000;
    const { rows, heap, flight, clusters, cluster, modules } = clustered(count);
    const spacing = Math.cbrt(cluster.volume / count);
    clusters.carry(cluster, () => {});
    const before = new Float32Array(rows.pose);
    // A blade's width through the middle
    const left = clusters.strip(
      cluster,
      (position) => Math.abs(position[0]) < spacing,
      (out, offset) => out.set([0, 1, 0], offset),
      {},
    );
    expect(left).toBeGreaterThan(count * 0.05);
    const moving = [...cluster.moving];
    // Part of the way there, no member is inside the ball deeper than it started or is going
    clusters.seat(cluster, 1 / 60, 1, Infinity, undefined);
    clusters.carry(cluster, () => {});
    for (const i of moving) {
      const from = Math.hypot(before[i * 7], before[i * 7 + 1], before[i * 7 + 2]);
      const now = Math.hypot(rows.pose[i * 7], rows.pose[i * 7 + 1], rows.pose[i * 7 + 2]);
      expect(now).toBeGreaterThan(from - 3 * spacing);
    }
    seated(modules, cluster);
    clusters.carry(cluster, () => {});
    // Most of what now lies where the cut went came from beside it, a few slots off; the rest
    // slid further down the cut or came over the surface to its rim
    let filled = 0;
    let near = 0;
    for (const i of moving) {
      if (Math.abs(rows.pose[i * 7]) >= spacing) continue;
      filled++;
      const came = Math.hypot(
        rows.pose[i * 7] - before[i * 7],
        rows.pose[i * 7 + 1] - before[i * 7 + 1],
        rows.pose[i * 7 + 2] - before[i * 7 + 2],
      );
      if (came < 4 * spacing) near++;
    }
    expect(filled).toBeGreaterThan(left * 0.9);
    expect(near / filled).toBeGreaterThan(0.6);
    // The ball is whole: as full where the cut went as it was
    let within = 0;
    for (const i of cluster.members) if (Math.abs(rows.pose[i * 7]) < spacing) within++;
    expect(within).toBeGreaterThan(left * 0.9);
    expect(cluster.members).toHaveLength(count - left);
  });

  it('closes a gap no faster than packed props give way, however hard they are drawn in', () => {
    const { rows, heap, flight, clusters, cluster, modules } = clustered(4000);
    clusters.carry(cluster, () => {});
    const left = clusters.strip(
      cluster,
      (position) => position[0] > 0,
      (out, offset) => out.set([0, 1, 0], offset),
      {},
    );
    expect(left).toBeGreaterThan(1000);
    clusters.carry(cluster, () => {});
    const before = new Float32Array(rows.pose);
    const moving = [...cluster.moving];
    expect(moving.length).toBeGreaterThan(100);
    const flow = 0.5;
    clusters.seat(cluster, 0.1, 1e9, flow, undefined);
    clusters.carry(cluster, () => {});
    // Half the ball is gone: the rest has further to go than a tenth of a second takes it
    expect(cluster.moving.length).toBeGreaterThan(moving.length / 2);
    for (const i of moving) {
      const moved = Math.hypot(
        rows.pose[i * 7] - before[i * 7],
        rows.pose[i * 7 + 1] - before[i * 7 + 1],
        rows.pose[i * 7 + 2] - before[i * 7 + 2],
      );
      // A step is taken straight and then brought to its depth: a little over, on a bend
      expect(moved).toBeLessThan(flow * 0.1 * 1.1);
    }
  });

  it('strips its outer shell and moves the rest into a smaller whole ball', () => {
    const { rows, heap, flight, clusters, cluster, modules } = clustered(1000);
    const radius = cluster.radius;
    clusters.carry(cluster, () => {});
    const left = clusters.strip(
      cluster,
      (_, inward) => inward < radius * 0.2,
      (out, offset) => out.set([0, 1, 0], offset),
      {},
    );
    // Outside 0.8 of the radius lies 1 - 0.8³ of the volume
    expect(left / 1000).toBeCloseTo(1 - 0.8 ** 3, 1);
    expect(cluster.members.length).toBe(1000 - left);
    expect(cluster.radius).toBeCloseTo(radiusOf((1000 - left) * CELL * CELL * LAYER));
    // As many members as left move in, into their slots
    expect(cluster.moving.length).toBeLessThanOrEqual(left);
    seated(modules, cluster);
    clusters.carry(cluster, () => {});
    for (const index of cluster.members) {
      const p = rows.pose.subarray(index * 7, index * 7 + 3);
      expect(vec3.length(p as unknown as vec3)).toBeLessThanOrEqual(cluster.radius + 1e-6);
    }
    expect(flight.size).toBe(left);
  });

  it('falls into heaps of the same volume, standing as a cone', () => {
    const { rows, heap, flight, clusters, cluster, modules } = clustered(3000);
    const volume = cluster.volume;
    cluster.position[1] = cluster.radius;
    clusters.collapse(cluster);
    expect(clusters.list).toHaveLength(0);
    land(modules);
    expect(heap.size).toBe(3000);
    expect(heapVolume(modules)).toBeCloseTo(volume);
    // A cone of that volume at the angle of repose (0.7) stands h = 0.7 r: V = π r³ 0.7 / 3
    const cone = Math.cbrt((3 * volume) / (Math.PI * 0.7)) * 0.7;
    const peak = heap.topAt(0.05, 0.05) ?? heap.topAt(-0.05, -0.05)!;
    expect(peak).toBeGreaterThan(cone * 0.5);
    expect(peak).toBeLessThan(cone * 1.6);
  });

  it('falls apart from where its members are, each settling into its place over its fall', () => {
    const { rows, heap, flight, clusters, cluster, modules } = clustered(500);
    cluster.position[1] = cluster.radius;
    const before = new Map<number, number[]>();
    clusters.carry(cluster, (index) =>
      before.set(index, [...rows.pose.subarray(index * 7, index * 7 + 3)]),
    );
    clusters.collapse(cluster);
    // Counted in the heaps at once, but drawn where each was in the ball
    expect(heap.size).toBe(500);
    for (const [index, p] of before) {
      expect([...rows.pose.subarray(index * 7, index * 7 + 3)]).toEqual(p);
    }
    const top = [...before].reduce((a, b) => (b[1][1] > a[1][1] ? b : a))[0];
    const heights: number[] = [];
    for (let step = 0; step < 600 && heap.settling > 0; step++) {
      advance(modules);
      heights.push(rows.pose[top * 7 + 1]);
    }
    expect(heap.settling).toBe(0);
    // The topmost member comes down over frames, never back up, and no faster than a fall
    expect(heights.length).toBeGreaterThan(5);
    for (let k = 1; k < heights.length; k++) expect(heights[k]).toBeLessThanOrEqual(heights[k - 1]);
    const drop = before.get(top)![1] - heights[heights.length - 1];
    expect(heights.length / 60).toBeGreaterThanOrEqual(Math.sqrt((2 * drop) / 9.8) - 1 / 60);
  });

  it('merges into the bigger one, keeping every member and the volume', () => {
    const modules = field(300);
    const big = modules.clusters.gatherAt([0, 0, 0], 0, 0);
    const small = modules.clusters.gatherAt([1, 0, 0], 0, 0);
    for (let i = 0; i < 200; i++) gathered(modules, big, i, [0, 1, 0]);
    for (let i = 200; i < 300; i++) gathered(modules, small, i, [1, 1, 0]);
    modules.clusters.merge(big, small);
    expect(modules.clusters.list).toEqual([big]);
    expect(big.members).toHaveLength(300);
    expect(big.volume).toBeCloseTo(300 * CELL * CELL * LAYER);
    expect(small.alive).toBe(false);
  });

  it('takes in the heaped props its ball lies over', () => {
    const modules = field(100);
    for (let i = 0; i < 50; i++) modules.lay(i, [0.05, 0, 0.05]);
    const cluster = modules.clusters.gatherAt([0.05, 0.05, 0.05], 0, 0);
    for (let i = 50; i < 100; i++) gathered(modules, cluster, i, [0, 1, 0]);
    const { heap, rows, clusters } = modules;
    const before = heap.size;
    heap.under(
      cluster.position,
      () => cluster.radius,
      (index) => {
        const s = index * 7;
        const { pose } = rows;
        clusters.join(cluster, index, pose.subarray(s, s + 3), pose.subarray(s + 3, s + 7));
      },
    );
    const taken = before - heap.size;
    expect(taken).toBeGreaterThan(0);
    expect(cluster.members).toHaveLength(50 + taken);
  });
});
