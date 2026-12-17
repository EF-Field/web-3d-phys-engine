import { describe, expect, it } from 'vitest';
import { blow, type Blow, scatter } from '../index';

describe('a blow on a body that may break', () => {
  it('passes on the impulse of the pair moving on as one', () => {
    // Together at 30·12 / 90 = 4 m/s: the body gained 60·4
    expect(blow(30, 60, 12).impulse).toBeCloseTo(240);
    expect(blow(0, 60, 12).impulse).toBe(0);
    expect(blow(Infinity, 60, 4).impulse).toBeCloseTo(240);
  });
});

describe('the pieces of a body a blow broke', () => {
  const count = 2000;
  const direction: [number, number, number] = [0.6, 0, 0.8];
  const point: [number, number, number] = [0, 1.2, 0];
  let seed = 1;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  // 50 kg standing, 1.6 m high
  const centers = Float32Array.from({ length: 3 * count }, (_, i) =>
    i % 3 === 1 ? 1.6 * random() : 0.4 * random() - 0.2,
  );
  const masses = new Float32Array(count).fill(50 / count);

  function thrown(given: Blow, threshold: number, apart: number, held = 0) {
    const out = new Float32Array(3 * count);
    scatter(
      out,
      { count, centers, masses },
      { blow: given, threshold, apart, energy: held, point, direction, reach: 0.35 },
      random,
    );
    const momentum = [0, 0, 0];
    let energy = 0;
    const along: number[] = [];
    for (let i = 0; i < count; i++) {
      const v = out.subarray(3 * i, 3 * i + 3);
      for (let k = 0; k < 3; k++) {
        momentum[k] += masses[i] * v[k];
        energy += 0.5 * masses[i] * v[k] ** 2;
      }
      along.push(v[0] * direction[0] + v[1] * direction[1] + v[2] * direction[2]);
    }
    return { momentum, energy, along, out };
  }
  const high = (i: number) => centers[3 * i + 1];
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;

  it('burst out every way from a body a blow only just broke, none into the ground', () => {
    const { energy, momentum, out } = thrown(blow(20, 50, 12.6), 180, 1, 24.5);
    expect(energy).toBeCloseTo(50 * 24.5, -1);
    expect(Math.hypot(momentum[0], momentum[2])).toBeLessThan(1);
    const ways = [0, 0, 0, 0];
    for (let i = 0; i < count; i++) {
      ways[(out[3 * i] > 0 ? 1 : 0) + (out[3 * i + 2] > 0 ? 2 : 0)]++;
      expect(out[3 * i + 1]).toBeGreaterThan(-0.1);
    }
    for (const way of ways) expect(way).toBeGreaterThan(0.15 * count);
  });

  it('go the faster the farther out they lie, so the outline grows', () => {
    const { out } = thrown(blow(20, 50, 12.6), 180, 0, 200);
    const speed = (i: number) => Math.hypot(...out.subarray(3 * i, 3 * i + 3));
    const all = Array.from({ length: count }, (_, i) => i);
    // By its place across and up the body, which is four times as high as it is wide
    const place = (i: number) =>
      Math.hypot(centers[3 * i] / 0.2, (high(i) - 0.8) / 0.8, centers[3 * i + 2] / 0.2);
    const ends = all.filter((i) => place(i) > 1.2).map(speed);
    const middle = all.filter((i) => place(i) < 0.6).map(speed);
    expect(mean(ends)).toBeGreaterThan(1.5 * mean(middle));
    expect(mean(middle)).toBeGreaterThan(5);
  });

  it('go every way alike from a body however tall and thin', () => {
    const { out } = thrown(blow(20, 50, 12.6), 180, 0, 200);
    let [up, level] = [0, 0];
    for (let i = 0; i < count; i++) {
      up += Math.abs(out[3 * i + 1]) / count;
      level += (Math.abs(out[3 * i]) + Math.abs(out[3 * i + 2])) / (2 * count);
    }
    expect(up / level).toBeGreaterThan(0.6);
    expect(up / level).toBeLessThan(1.2);
  });

  it('fall where they stand where nothing held in the body bursts it and the blow only just broke it', () => {
    const { along } = thrown(blow(20, 50, 12.6), 180, 1);
    for (const speed of along) expect(Math.abs(speed)).toBeLessThan(0.2);
  });

  it('are carried off where a blow far past the threshold lands, and fall apart elsewhere', () => {
    const speed = 60;
    const { along } = thrown(blow(40, 50, speed), 180, 0);
    const struck = along.filter((_, i) => Math.abs(high(i) - point[1]) < 0.1);
    const feet = along.filter((_, i) => high(i) < 0.3);
    expect(mean(struck)).toBeGreaterThan(20);
    expect(Math.max(...along)).toBeLessThan(speed);
    expect(mean(feet)).toBeLessThan(1.5);
  });

  it('have no more momentum and energy than the striker had to give', () => {
    const hit = blow(40, 50, 60);
    const { momentum, energy } = thrown(hit, 180, 1);
    const given = Math.hypot(momentum[0], momentum[2]);
    expect(given).toBeGreaterThan(100);
    expect(given).toBeLessThan(hit.impulse - 180);
    // Level: the ground gives the burst its way up
    for (const k of [0, 2]) {
      expect(momentum[k] / momentum[2]).toBeCloseTo(direction[k] / direction[2], 1);
    }
    const left = (40 * 60 - 180 - given) / 40;
    expect(energy + 0.5 * 40 * left ** 2).toBeLessThan(0.5 * 40 * 60 ** 2);
  });

  it('all have what a force through the whole body gives past the threshold', () => {
    const { along, momentum } = thrown(blow(Infinity, 50, 9), 180, 0);
    for (const speed of along) expect(speed).toBeCloseTo(9 - 180 / 50, 3);
    expect(Math.hypot(...momentum)).toBeCloseTo(450 - 180, 1);
  });
});
