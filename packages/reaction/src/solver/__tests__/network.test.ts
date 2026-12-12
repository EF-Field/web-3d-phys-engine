import { describe, expect, it } from 'vitest';
import { settleNetwork, type PotentialNetwork } from '../network';

function network(amount: number[], capacity: number[], held: number[] = []): PotentialNetwork {
  const count = amount.length;
  const heldAt = new Float64Array(count).fill(NaN);
  held.forEach((value, node) => {
    if (value !== undefined) heldAt[node] = value;
  });
  return { amount: Float64Array.from(amount), capacity: Float64Array.from(capacity), held: heldAt };
}

const sum = (values: Float64Array) => values.reduce((total, value) => total + value, 0);

describe('a network of carriers of one quantity', () => {
  it('moves between two nodes what their relaxation moves, and loses none', () => {
    // 100 J/K at 400 K and 300 J/K at 300 K through 5 W/K: tau = 15 s, final 325 K
    let net = network([100 * 400, 300 * 300], [100, 300]);
    const dt = 0.01;
    for (let step = 0; step < 1500; step++) {
      const settled = settleNetwork(net, [{ a: 0, b: 1, conductance: 5 }], dt);
      expect(sum(settled.amount)).toBeCloseTo(130000, 6);
      net = { ...net, amount: settled.amount };
    }
    // One relaxation time: the difference is down by e
    expect(net.amount[0] / 100 - net.amount[1] / 300).toBeCloseTo(100 / Math.E, 9);
  });

  it('steps a chain of three implicitly: heat reaches the far end within the step', () => {
    // (C/dt + L) T' = C T/dt for 400 K, 300 K, 300 K, all 100 J/K, 10 W/K links, dt = 10 s
    const net = network([40000, 30000, 30000], [100, 100, 100]);
    const settled = settleNetwork(
      net,
      [
        { a: 0, b: 1, conductance: 10 },
        { a: 1, b: 2, conductance: 10 },
      ],
      10,
    );
    expect(settled.potential[2]).toBeGreaterThan(300);
    expect(20 * settled.potential[0] - 10 * settled.potential[1]).toBeCloseTo(4000, 6);
    expect(sum(settled.amount)).toBeCloseTo(100000, 6);
  });

  it('brings the ends of a link much faster than the step to one potential in one step', () => {
    const net = network([100 * 400, 300 * 300, 50 * 200], [100, 300, 50]);
    const settled = settleNetwork(
      net,
      [
        { a: 0, b: 1, conductance: 1e12 },
        { a: 1, b: 2, conductance: 2 },
      ],
      1,
    );
    expect(settled.group[0]).toBe(settled.group[1]);
    expect(settled.group[2]).not.toBe(settled.group[1]);
    expect(settled.potential[0]).toBe(settled.potential[1]);
    expect(sum(settled.amount)).toBeCloseTo(40000 + 90000 + 10000, 6);
    // What left the first node went through the fast link: 100 J/K cooled from 400 K
    expect(settled.flow[0]).toBeCloseTo(100 * (400 - settled.potential[0]), 6);
    // The slow link carried what the third node gained
    expect(settled.flow[1]).toBeCloseTo(settled.amount[2] - 10000, 6);
  });

  it('stays between the potentials it started from at any step length', () => {
    for (const dt of [1e-3, 1, 1e3, 1e6]) {
      const net = network([100 * 400, 300 * 300, 1 * 350], [100, 300, 1]);
      const settled = settleNetwork(
        net,
        [
          { a: 0, b: 2, conductance: 40 },
          { a: 2, b: 1, conductance: 0.5 },
        ],
        dt,
      );
      for (let node = 0; node < 3; node++) {
        expect(settled.potential[node]).toBeGreaterThanOrEqual(300);
        expect(settled.potential[node]).toBeLessThanOrEqual(400);
      }
      expect(sum(settled.amount)).toBeCloseTo(40000 + 90000 + 350, 6);
    }
  });

  it('takes from a held node what the free ones gain', () => {
    const net = network([0, 100 * 300], [0, 100], [500]);
    const settled = settleNetwork(net, [{ a: 0, b: 1, conductance: 10 }], 2);
    expect(settled.amount[1] - 30000).toBeCloseTo(settled.flow[0] * 2, 9);
    // Two alone: the exact relaxation toward the held potential, tau = 10 s
    expect(settled.potential[1]).toBeCloseTo(500 - 200 * Math.exp(-0.2), 9);
    expect(settled.potential[0]).toBe(500);
  });
});
