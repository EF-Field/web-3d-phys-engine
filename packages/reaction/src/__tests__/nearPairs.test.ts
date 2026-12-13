import { describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../content/standard';
import { createBody } from '../core/body';
import { type Box, findContacts, findSights, type Placed } from '../core/geometry';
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
