import { describe, expect, it } from 'vitest';
import type { AnimatedModel, RigNode } from '../../rig';
import { fitBodyCapsules } from '../capsules';
import { DEFAULT_CHAINS, skeletonCloth } from '../chains';
import { readClothRig } from '../cloth';
import type { RestSkinnedVertices } from '../tips';

const node = (
  name: string,
  children: number[],
  translation: [number, number, number],
): RigNode => ({ name, translation, rotation: [0, 0, 0, 1], scale: [1, 1, 1], children });

// Body joints Hip > Leg; off the hip a skirt of three, forked at its end, a lone trim, and a
// prop mount no vertex hangs from
const model: AnimatedModel = {
  nodes: [
    node('Scene', [1], [0, 0, 0]),
    node('Hip', [2, 3, 7, 8], [0, 1, 0]),
    node('Leg', [], [0.1, 0, 0]),
    node('Skirt1', [4], [0.2, 0, 0]),
    node('Skirt2', [5, 6], [0, -0.2, 0]),
    node('Skirt3_L', [], [0, -0.2, 0.05]),
    node('Skirt3_R', [], [0, -0.2, -0.05]),
    node('Trim', [], [-0.2, 0, 0]),
    node('Mount1', [9], [0, 0.1, 0]),
    node('Mount2', [], [0, 0.1, 0]),
  ],
  roots: [0],
  meshes: [],
  instances: [],
};
const body = (joint: string) => joint === 'Hip' || joint === 'Leg';
const bound: RestSkinnedVertices = (visit) => {
  for (const joint of [1, 2, 5, 6, 7]) visit([joint, -1, -1, -1], [1, 0, 0, 0], [0, 0, 0]);
};

describe('skeletonCloth', () => {
  const limbs = [
    { joint: 'Leg', a: [0, 0, 0] as const, b: [0, -0.8, 0] as const, radius: 0.08 },
    { joint: 'Leg', a: [5, 0, 0] as const, b: [6, 0, 0] as const, radius: 0.08 },
    { joint: 'Elsewhere', a: [0, 0, 0] as const, b: [0, 0, 0] as const, radius: 1 },
  ].map((limb) => ({ ...limb, a: [...limb.a], b: [...limb.b] })) as Parameters<
    typeof skeletonCloth
  >[3];
  const json = skeletonCloth(model, body, bound, limbs);

  it('makes a cloth of the chains off a joint of the body that carry vertices', () => {
    expect(json.cloths.map((cloth) => cloth.name)).toEqual(['Hip']);
    const [skirt] = json.cloths;
    expect(skirt.parents).toEqual([-1, 0, 1, 1]);
    expect(skirt.nodes[3]).toBe('Hip/Skirt1/Skirt2/Skirt3_R');
    // Three bones deep, however many it forks into
    expect(skirt.clampAngle![1]).toBe(DEFAULT_CHAINS.anglePerBone * 3);
  });

  it('keeps a chain out of the limbs in its reach alone', () => {
    // The limb on a joint the model lacks is dropped, the far one not given to the chain
    expect(json.colliders).toHaveLength(2);
    expect(json.cloths[0].colliders).toEqual([0]);
  });

  it('reads as a rig', () => {
    expect(readClothRig(model, json).particleCount).toBe(4);
  });
});

describe('fitBodyCapsules', () => {
  it('fits a limb along its length and gives it in the frame of its joint', () => {
    // A capsule of radius 0.1 about x = 0.1, from y = 0.9 down to 0.1
    const skin: RestSkinnedVertices = (visit) => {
      for (let ring = 0; ring <= 16; ring++) {
        for (let k = 0; k < 24; k++) {
          const turn = (k / 24) * Math.PI * 2;
          const y = 1 - ring / 16;
          const past = Math.max(y - 0.9, 0.1 - y, 0);
          const r = Math.sqrt(Math.max(0, 0.01 - past * past));
          visit(
            [2, 1, -1, -1],
            [0.7, 0.3, 0, 0],
            [0.1 + Math.cos(turn) * r, y, Math.sin(turn) * r],
          );
        }
      }
      visit([4, -1, -1, -1], [1, 0, 0, 0], [0, 0, 0]);
    };
    const capsules = fitBodyCapsules(model, body, skin);
    expect(capsules.map((capsule) => capsule.joint)).toEqual(['Leg']);
    const [{ a, b, radius }] = capsules;
    expect(radius).toBeGreaterThan(0.08);
    expect(radius).toBeLessThan(0.102);
    // The joint is at (0.1, 1, 0)
    const ends = [a[1], b[1]].sort((x, y) => x - y);
    expect(ends[0]).toBeCloseTo(-0.9, 1);
    expect(ends[1]).toBeCloseTo(-0.1, 1);
    expect(Math.hypot(a[0], a[2])).toBeLessThan(0.03);
  });
});
