import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../content/standard';
import { createBody } from '../core/body';
import {
  type Box,
  findCatches,
  findContacts,
  findSights,
  type Placed,
  type PlacedCatch,
} from '../core/geometry';
import { nearPairs } from '../core/nearPairs';
import { compileRules } from '../core/rules';

const rules = compileRules(STANDARD_CONTENT);

// A seeded generator: the same boxes every run
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

// Leaves strewn over a patch of ground, some on top of others, and a few higher up
function litter(count: number, seed: number): Placed[] {
  const next = random(seed);
  return Array.from({ length: count }, (_, index) => {
    const size: Box['size'] = [0.04 + next() * 0.06, 0.002, 0.03 + next() * 0.04];
    const box: Box = {
      center: [
        next() * 1.5,
        index % 17 === 0 ? next() * 0.6 : Math.floor(next() * 3) * 0.002,
        next() * 1.5,
      ],
      size,
    };
    const body = createBody(rules, {
      parts: [{ substance: 'wood', mass: 1e-3 }],
      temperature: 300,
    });
    body.area = 2 * size[0] * size[2];
    return { body, box };
  });
}

describe('pairs of boxes near each other', () => {
  it('leaves out no pair within reach', () => {
    const placed = litter(400, 7);
    const boxes = placed.map((item) => item.box);
    for (const [side, top] of [
      [0.001, 0.001],
      [0.03, 0.4],
      [0.2, 0.05],
    ]) {
      const seen = new Set<number>();
      let last = -1;
      nearPairs(boxes, side, top, (a, b) => {
        expect(b).toBeGreaterThan(a);
        // In order: a rising, b rising within a
        expect(a * boxes.length + b).toBeGreaterThan(last);
        last = a * boxes.length + b;
        seen.add(last);
      });
      expect(seen.size).toBeLessThan((boxes.length * (boxes.length - 1)) / 4);
      for (let a = 0; a < boxes.length; a++) {
        for (let b = a + 1; b < boxes.length; b++) {
          const gap = [0, 1, 2].map(
            (k) =>
              Math.abs(boxes[a].center[k] - boxes[b].center[k]) -
              (boxes[a].size[k] + boxes[b].size[k]) / 2,
          );
          const widest = Math.max(...gap);
          const within = widest === gap[1] ? widest <= top : widest <= side;
          if (within) expect(seen.has(a * boxes.length + b)).toBe(true);
        }
      }
    }
  });

  it('finds the contacts and sights that trying every pair finds', () => {
    const placed = litter(300, 3);
    // Sixteen at a time are tried pair by pair: what they find among themselves is the measure
    const contacts = findContacts(rules, placed);
    const sights = findSights(placed);
    expect(contacts.length).toBeGreaterThan(50);
    expect(sights.length).toBeGreaterThan(50);
    const touching = new Set(contacts.map(({ a, b }) => a * placed.length + b));
    for (let a = 0; a < placed.length; a++) {
      for (let b = a + 1; b < placed.length; b++) {
        const [pair] = findContacts(rules, [placed[a], placed[b]]);
        expect(touching.has(a * placed.length + b)).toBe(pair !== undefined);
      }
    }
    // A sight between two alone is what the two could exchange at most: every such pair is
    // among those found, unless nearer ones took its faces first
    const seeing = new Map(sights.map((sight) => [sight.a * placed.length + sight.b, sight]));
    let alone = 0;
    for (let a = 0; a < placed.length; a++) {
      for (let b = a + 1; b < placed.length; b++) {
        const [pair] = findSights([placed[a], placed[b]]);
        if (!pair) {
          expect(seeing.has(a * placed.length + b)).toBe(false);
          continue;
        }
        alone++;
        const found = seeing.get(a * placed.length + b);
        if (found) expect(found.area).toBeLessThanOrEqual(pair.area * (1 + 1e-12));
      }
    }
    expect(alone).toBeGreaterThanOrEqual(sights.length);
  });
});

// What lies under each body, every body against every other: what findCatches' grid must agree
// with exactly
function catchesByEveryPair(placed: readonly Placed[]): PlacedCatch[] {
  const catches: PlacedCatch[] = [];
  const top = (box: Box) => box.center[1] + box.size[1] / 2;
  for (let source = 0; source < placed.length; source++) {
    const over = placed[source].box;
    const footprint = over.size[0] * over.size[2];
    if (!(placed[source].body.mass > 0) || !(footprint > 0)) continue;
    const below: { target: number; area: number }[] = [];
    for (let target = 0; target < placed.length; target++) {
      const under = placed[target].box;
      if (target === source || !(placed[target].body.mass > 0)) continue;
      if (!(top(under) < top(over)) || !(under.center[1] < over.center[1])) continue;
      const span = (k: number) =>
        Math.min(over.center[k] + over.size[k] / 2, under.center[k] + under.size[k] / 2) -
        Math.max(over.center[k] - over.size[k] / 2, under.center[k] - under.size[k] / 2);
      const x = span(0);
      const z = span(2);
      if (x > 0 && z > 0) below.push({ target, area: x * z });
    }
    below.sort((a, b) => top(placed[b.target].box) - top(placed[a.target].box));
    let left = footprint;
    for (const { target, area } of below) {
      const caught = Math.min(area, left);
      if (!(caught > 0)) break;
      catches.push({ source, target, share: caught / footprint });
      left -= caught;
    }
  }
  return catches;
}

describe('what lies under each body', () => {
  it('is what every body against every other finds, a wide floor among them', () => {
    const placed = litter(600, 11);
    const floor = createBody(rules, {
      parts: [{ substance: 'stone', mass: 50 }],
      temperature: 300,
    });
    placed.push({ body: floor, box: { center: [0.75, -0.05, 0.75], size: [3, 0.1, 3] } });
    const expected = catchesByEveryPair(placed);
    expect(expected.length).toBeGreaterThan(600);
    expect(findCatches(placed)).toEqual(expected);
  });
});
