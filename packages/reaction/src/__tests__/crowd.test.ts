import { describe, expect, it } from 'vitest';
import { SpatialGrid } from '@ecs/core/spatial/SpatialGrid';
import { STANDARD_CONTENT } from '../content/standard';
import { createBody } from '../core/body';
import { coverInCrowd, findCrowd, radiateInCrowd } from '../core/crowd';
import type { Placed } from '../core/geometry';
import { createAir } from '../core/medium';
import { compileRules } from '../core/rules';

const rules = compileRules(STANDARD_CONTENT);
const medium = createAir(rules.substances.length);

function leaf(x: number, y: number, z: number, temperature: number, mass = 1e-3): Placed {
  const body = createBody(rules, {
    parts: [{ substance: 'wood', mass }],
    temperature,
    area: 0.008,
  });
  return { body, box: { center: [x, y, z], size: [0.08, 0.002, 0.05] } };
}

// Leaves 2 cm apart every way, the first few of them hot
function heap(side: number, hot: number, mass?: number): Placed[] {
  const placed: Placed[] = [];
  for (let i = 0; i < side ** 3; i++) {
    const [x, y, z] = [i % side, Math.floor(i / side) % side, Math.floor(i / side ** 2)];
    placed.push(leaf(x * 0.02, y * 0.02, z * 0.02, i < hot ? 1200 : 300, mass));
  }
  return placed;
}

// Each body's share open to the world and to the air, after `dt` seconds of radiating
function radiate(placed: Placed[], dt: number): { open: number[]; access: number[] } {
  const members = placed.map((_, index) => index);
  const crowd = findCrowd(placed, members, new SpatialGrid(1));
  const open = placed.map(() => 1);
  const access = placed.map(() => 1);
  coverInCrowd(crowd, medium, rules.content.contact.air, open, access);
  radiateInCrowd(rules, crowd, placed, dt);
  return { open, access };
}

describe('a crowd radiating through the cells', () => {
  it('passes heat from the hot to the cold about them, none made or lost', () => {
    const placed = heap(8, 40);
    const before = placed.map(({ body }) => body.enthalpy);
    radiate(placed, 0.05);
    const gained = placed.map(({ body }, i) => body.enthalpy - before[i]);
    const given = gained.slice(0, 40).reduce((sum, heat) => sum + heat, 0);
    expect(given).toBeLessThan(0);
    expect(Math.abs(gained.reduce((sum, heat) => sum + heat, 0))).toBeLessThan(1e-9 * -given);
    for (const heat of gained.slice(40)) expect(heat).toBeGreaterThanOrEqual(0);
    // A layer next to the hot ones takes more than the far side of the heap
    expect(gained[70]).toBeGreaterThan(10 * gained[511]);
  });

  it('brings a scrap no further than to what is about it, however long the step', () => {
    const placed = heap(6, 30, 1e-6);
    radiate(placed, 0.25);
    for (const { body } of placed) {
      expect(body.temperature).toBeGreaterThanOrEqual(299.9);
      expect(body.temperature).toBeLessThanOrEqual(1200.1);
    }
  });

  it('leaves a body deep inside next to nothing open, one at the edge more', () => {
    const { open } = radiate(heap(12, 0), 0.05);
    const inside = open[6 + 12 * 6 + 144 * 6];
    expect(inside).toBeLessThan(0.05);
    expect(open[0]).toBeGreaterThan(5 * inside);
  });

  it('lets a body with no other about it see and breathe freely', () => {
    const placed = [leaf(0, 0, 0, 1200), leaf(3, 0, 0, 300)];
    const before = placed.map(({ body }) => body.enthalpy);
    const { open, access } = radiate(placed, 0.05);
    expect(open).toEqual([1, 1]);
    expect(access).toEqual([1, 1]);
    expect(placed.map(({ body }) => body.enthalpy)).toEqual(before);
  });
});
