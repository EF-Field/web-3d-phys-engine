import { readClothRig, type ClothJson, type ClothRig } from '@animation/cloth/cloth';
import type { AnimatedModel, RigNode } from '@animation/rig';
import { beforeAll, describe, expect, it } from 'vitest';
import type { ClothJob } from '../../../../../frame/types';
import { ServiceTokens } from '../../../../core/decorators';
import { instanceKey } from '../../../../core/drawOwnership';
import { scoped } from '../../../../core/resourceGraph';
import { HeadlessCompute } from '../../HeadlessCompute';
import { ClothStage, clothOwner } from '../ClothStage';

let compute: HeadlessCompute;

beforeAll(async () => {
  compute = await HeadlessCompute.create(() => [new ClothStage()]);
});

async function read(key: Parameters<typeof scoped>[0], part: string): Promise<Float32Array> {
  const buffer = compute.service(ServiceTokens.BUFFER_MANAGER).getBuffer(scoped(key, part));
  if (!buffer) throw new Error(`no ${part} buffer`);
  return new Float32Array(await compute.read(buffer));
}

const node = (name: string, children: number[] = []): RigNode => ({
  name,
  translation: [0, 0, 0],
  rotation: [0, 0, 0, 1],
  scale: [1, 1, 1],
  children,
});

// Root/A0/A1/A2/A3, and Root/Leg for a collider
const model: AnimatedModel = {
  nodes: [
    node('Root', [1, 5]),
    node('A0', [2]),
    node('A1', [3]),
    node('A2', [4]),
    node('A3'),
    node('Leg'),
  ],
  roots: [0],
  meshes: [],
  instances: [],
};

function chainJson(
  overrides: Partial<ClothJson['cloths'][number]> = {},
  colliders: ClothJson['colliders'] = [],
): ClothJson {
  const nodes = ['A0', 'A0/A1', 'A0/A1/A2', 'A0/A1/A2/A3'];
  const each = (v: number) => nodes.map(() => v);
  return {
    schemaVersion: 1,
    colliders,
    cloths: [
      {
        name: 'chain',
        nodes,
        parents: [-1, 0, 1, 2],
        radius: each(0.01),
        gravity: each(-9.8),
        gravityDirection: [0, 1, 0],
        drag: each(0.05),
        worldMove: each(0),
        worldRotation: each(0),
        maxMoveSpeed: 3,
        maxRotationSpeed: 720,
        stiffness: each(1),
        clampDistance: [0.9, 1],
        averageRotation: true,
        collision: colliders.length > 0,
        friction: 0,
        colliders: colliders.map((_, i) => i),
        blendWeight: 1,
        ...overrides,
      },
    ],
  };
}

// The chain's animated pose: straight out along +x from the origin, 0.1 apart
function animatedChain(rig: ClothRig): Float32Array {
  const anim = new Float32Array(rig.particleCount * 16);
  for (let i = 0; i < rig.particleCount; i++) {
    anim.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, (rig.node[i] - 1) * 0.1, 0, 0, 1], i * 16);
  }
  return anim;
}

// Each simulation its own character of its own asset: the stage keeps their GPU state by key
let characters = 0;

function jobOf(rig: ClothRig, colliders: Float32Array): ClothJob {
  const entityId = ++characters;
  return {
    entityId,
    assetId: `chain${entityId}`,
    rig,
    anim: animatedChain(rig),
    colliders,
    previousColliders: colliders,
    inertiaRotation: new Float32Array([0, 0, 0, 1]),
    inertiaTranslation: new Float32Array(3),
    worldToModel: new Float32Array([0, 0, 0, 1]),
    wind: new Float32Array(4),
    dt: 1 / 60,
    swingDamping: 1,
    weights: new Float32Array(rig.particleCount).fill(1),
    reset: true,
    palettes: [],
  };
}

// Step the chain `frames` times; returns each particle's output world matrix
async function simulate(
  json: ClothJson,
  colliders: Float32Array,
  frames: number,
  // Per frame: adjust the job before it steps; what it returns after the step is recorded
  onFrame?: (job: ClothJob, frame: number) => void,
  record?: (world: Float32Array) => number,
  // The model whose rest pose the rig reads (the chain's nodes all at the origin by default)
  rest: AnimatedModel = model,
): Promise<{ rig: ClothRig; world: Float32Array; recorded: number[] }> {
  const rig = readClothRig(rest, json);
  const job = jobOf(rig, colliders);
  const recorded: number[] = [];
  for (let frame = 0; frame < frames; frame++) {
    job.reset = frame === 0;
    onFrame?.(job, frame);
    await compute.run({ cloth: [job] });
    if (record) recorded.push(record(await read(clothOwner(job), 'world')));
  }
  return { rig, world: await read(clothOwner(job), 'world'), recorded };
}

const position = (world: Float32Array, i: number) => [
  world[i * 16 + 12],
  world[i * 16 + 13],
  world[i * 16 + 14],
];
const distance = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe('cloth_simulate.wgsl', () => {
  it('lets a free chain hang under gravity, its root anchored and its bones keeping their length', async () => {
    const { rig, world } = await simulate(chainJson(), new Float32Array(0), 600);
    const root = position(world, 0);
    expect(root).toEqual([0, 0, 0]);
    let previous = root;
    for (let i = 1; i < rig.particleCount; i++) {
      const p = position(world, i);
      expect(distance(p, previous)).toBeGreaterThan(0.09 - 1e-4);
      expect(distance(p, previous)).toBeLessThan(0.1 + 1e-4);
      previous = p;
    }
    // Hanging straight down, at rest
    const tip = position(world, rig.particleCount - 1);
    expect(tip[0]).toBeLessThan(0.02);
    expect(tip[1]).toBeLessThan(-0.27);
  });

  it('keeps a stiff bone at its rest length while it swings, with no ratio limits', async () => {
    // 20 frames in: falling from horizontal, far from rest
    const { rig, world } = await simulate(
      chainJson({ clampDistance: undefined }),
      new Float32Array(0),
      20,
    );
    let previous = position(world, 0);
    for (let i = 1; i < rig.particleCount; i++) {
      const p = position(world, i);
      expect(Math.abs(distance(p, previous) - 0.1)).toBeLessThan(1e-4);
      previous = p;
    }
  });

  it('holds the animated shape where the chain restores fully', async () => {
    const json = chainJson({ restore: [1, 1, 1, 1] });
    const { rig, world } = await simulate(json, new Float32Array(0), 120);
    for (let i = 0; i < rig.particleCount; i++) {
      expect(distance(position(world, i), [(rig.node[i] - 1) * 0.1, 0, 0])).toBeLessThan(1e-3);
    }
  });

  it('bends each joint no farther than its angle limit from the parent bone', async () => {
    const limit = 20;
    const { rig, world } = await simulate(
      chainJson({ clampAngle: [0, limit, limit, limit] }),
      new Float32Array(0),
      300,
    );
    // The animated chain is straight along +x, so each bone's limit is about the bone before it
    // (the first bone's, about its animated direction)
    let previous = position(world, 0);
    let before = [1, 0, 0];
    for (let i = 1; i < rig.particleCount; i++) {
      const p = position(world, i);
      const d = [p[0] - previous[0], p[1] - previous[1], p[2] - previous[2]];
      const length = Math.hypot(...d);
      const cos = (d[0] * before[0] + d[1] * before[1] + d[2] * before[2]) / length;
      expect((Math.acos(Math.min(cos, 1)) * 180) / Math.PI).toBeLessThan(limit + 0.5);
      before = d.map((v) => v / length);
      previous = p;
    }
    // Hanging: the limits add up down the chain
    const last = position(world, rig.particleCount - 1);
    const lastBone = [last[0] - position(world, 2)[0], last[1] - position(world, 2)[1]];
    expect((Math.atan2(-lastBone[1], lastBone[0]) * 180) / Math.PI).toBeGreaterThan(limit * 2);
  });

  it('keeps the animated pose where no time passes', async () => {
    const { rig, world } = await simulate(chainJson(), new Float32Array(0), 3, (job) => {
      job.dt = 0;
      job.reset = true;
    });
    for (let i = 0; i < rig.particleCount; i++) {
      const [x, y, z] = position(world, i);
      expect(x).toBeCloseTo(i * 0.1, 5);
      expect(y).toBeCloseTo(0, 5);
      expect(z).toBeCloseTo(0, 5);
    }
  });

  it('settles a restoring chain knocked aside without ringing', async () => {
    // A weightless chain that restores toward its straight animated shape; one frame the
    // character jumps 0.1 sideways, leaving the chain behind, then it settles
    const { recorded } = await simulate(
      chainJson({
        gravity: [0, 0, 0, 0],
        drag: [0, 0, 0, 0],
        restore: [0, 0.05, 0.05, 0.05],
        worldMove: [1, 1, 1, 1],
      }),
      new Float32Array(0),
      240,
      (job, frame) => job.inertiaTranslation.set(frame === 10 ? [0, 0, -0.1] : [0, 0, 0]),
      (world) => world[3 * 16 + 14], // the tip's z
    );
    const after = recorded.slice(11);
    expect(Math.abs(after[0])).toBeGreaterThan(0.01);
    // Back to the animated shape, never swinging through it to the other side
    expect(Math.abs(after[after.length - 1])).toBeLessThan(1e-3);
    const sign = Math.sign(after[0]);
    expect(after.every((z) => z * sign > -1e-3)).toBe(true);
  });

  it('lags behind the body’s own motion and swings back past it when the swing damping is below 1', async () => {
    // A weightless restoring chain; one frame the animation moves the whole chain 0.1 to -z
    const shifted = (job: ClothJob, frame: number) => {
      job.swingDamping = 0.2;
      if (frame === 10) {
        for (let i = 0; i < job.rig.particleCount; i++) job.anim[i * 16 + 14] = -0.1;
      }
    };
    const { recorded } = await simulate(
      chainJson({ gravity: [0, 0, 0, 0], drag: [0, 0, 0, 0], restore: [0, 0.05, 0.05, 0.05] }),
      new Float32Array(0),
      240,
      shifted,
      (world) => world[3 * 16 + 14] + 0.1, // the tip's z from its animated place
    );
    const after = recorded.slice(10);
    // Left behind first, then past the animated place on the other side, then settled
    expect(after[0]).toBeGreaterThan(0.05);
    expect(Math.min(...after)).toBeLessThan(-0.01);
    expect(Math.abs(after[after.length - 1])).toBeLessThan(2e-3);
  });

  it('sags a restoring chain under gravity as far whatever the substep length', async () => {
    const sag = async (dt: number) => {
      const json = chainJson({ restore: [0, 0.1, 0.1, 0.1], drag: [0, 0.2, 0.2, 0.2] });
      const { rig, world } = await simulate(json, new Float32Array(0), 900, (job) => {
        job.dt = dt;
      });
      return position(world, rig.particleCount - 1)[1];
    };
    const reference = await sag(1 / 90); // one 1/90 s substep a frame
    const finer = await sag(1 / 60); // two 1/120 s substeps
    expect(reference).toBeLessThan(-0.01);
    // One projection per substep leaves the restore's coupling with the bone length a little
    // step-dependent; each spring alone is not
    expect(Math.abs(finer - reference)).toBeLessThan(Math.abs(reference) * 0.08);
  });

  it('keeps the particles out of a capsule under the chain', async () => {
    // A horizontal capsule along z, 0.15 below the chain's middle, radius 0.05
    const capsule: ClothJson['colliders'] = [
      {
        node: 'Leg',
        shape: 'capsule',
        a: [0.2, -0.15, -1],
        b: [0.2, -0.15, 1],
        ra: 0.05,
        rb: 0.05,
      },
    ];
    const { rig, world } = await simulate(
      chainJson({}, capsule),
      new Float32Array([0.2, -0.15, -1, 0.05, 0.2, -0.15, 1, 0.05]),
      600,
    );
    for (let i = 0; i < rig.particleCount; i++) {
      const p = position(world, i);
      expect(Math.hypot(p[0] - 0.2, p[1] + 0.15)).toBeGreaterThan(0.05 + 0.01 - 1e-3);
    }
  });

  it('levers a whole chain open from its root when a limb pushes it low down', async () => {
    // The chain hangs straight down, held there by its animation and a 20° angle limit. A thigh
    // (a capsule along z) rises against its lower half from the front: the chain must swing out
    // from the root around it, not just fold behind it at the joint the thigh reaches
    const hanging = (job: ClothJob) => {
      for (let i = 0; i < job.rig.particleCount; i++) {
        job.anim.set(
          [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -(job.rig.node[i] - 1) * 0.1, 0, 1],
          i * 16,
        );
      }
    };
    const center = [0.03, -0.26];
    const thigh = new Float32Array([center[0], center[1], -1, 0.06, center[0], center[1], 1, 0.06]);
    const capsule: ClothJson['colliders'] = [
      {
        node: 'Leg',
        shape: 'capsule',
        a: [0.03, -0.26, -1],
        b: [0.03, -0.26, 1],
        ra: 0.06,
        rb: 0.06,
      },
    ];
    const { rig, world } = await simulate(
      chainJson({ restore: [0.2, 0.2, 0.2, 0.2], clampAngle: [0, 20, 20, 20] }, capsule),
      thigh,
      300,
      (job) => hanging(job),
    );
    for (let i = 0; i < rig.particleCount; i++) {
      const p = position(world, i);
      expect(Math.hypot(p[0] - center[0], p[1] - center[1])).toBeGreaterThan(0.06 + 0.01 - 2e-3);
    }
    // The first bone, above the thigh, swings out with the rest, and the joint the thigh
    // reaches stays near its animated (straight) bend: one-way, it folds there by over 50°
    expect(position(world, 1)[0]).toBeLessThan(-0.005);
    const [p1, p2, p3] = [1, 2, 3].map((i) => position(world, i));
    const upper = [p2[0] - p1[0], p2[1] - p1[1]];
    const lower = [p3[0] - p2[0], p3[1] - p2[1]];
    const fold = Math.acos(
      (upper[0] * lower[0] + upper[1] * lower[1]) / (Math.hypot(...upper) * Math.hypot(...lower)),
    );
    expect((fold * 180) / Math.PI).toBeLessThan(20);
  });

  it('holds a chain to its animation at weight 0 and still keeps it out of a collider', async () => {
    // The animated chain runs along +x straight through a capsule along z at x = 0.2
    const capsule: ClothJson['colliders'] = [
      { node: 'Leg', shape: 'capsule', a: [0.2, 0, -1], b: [0.2, 0, 1], ra: 0.03, rb: 0.03 },
    ];
    const { rig, world } = await simulate(
      chainJson({ restore: [0.1, 0.1, 0.1, 0.1] }, capsule),
      new Float32Array([0.2, 0, -1, 0.03, 0.2, 0, 1, 0.03]),
      300,
      (job) => job.weights.fill(0),
    );
    for (let i = 0; i < rig.particleCount; i++) {
      const p = position(world, i);
      expect(Math.hypot(p[0] - 0.2, p[1])).toBeGreaterThan(0.03 + 0.01 - 2e-3);
    }
    // Short of the capsule it keeps to its animation, gravity notwithstanding, but for the
    // little the chain turns about its root to clear the capsule
    expect(distance(position(world, 1), [0.1, 0, 0])).toBeLessThan(0.03);
  });

  it('keeps the bones, not only the joints, out of a capsule thinner than the joint spacing', async () => {
    // A thin capsule along z that the hanging chain's second bone crosses between its joints,
    // which both stay farther from its axis than radius + particle radius
    const axis = [0.005, -0.15];
    const capsule: ClothJson['colliders'] = [
      {
        node: 'Leg',
        shape: 'capsule',
        a: [axis[0], axis[1], -1],
        b: [axis[0], axis[1], 1],
        ra: 0.02,
        rb: 0.02,
      },
    ];
    const { rig, world } = await simulate(
      chainJson({}, capsule),
      new Float32Array([axis[0], axis[1], -1, 0.02, axis[0], axis[1], 1, 0.02]),
      600,
    );
    // Distance in the xy plane from the capsule's axis to each bone segment
    for (let i = 1; i < rig.particleCount; i++) {
      const a = position(world, i - 1);
      const b = position(world, i);
      const d = [b[0] - a[0], b[1] - a[1]];
      const t = Math.min(
        1,
        Math.max(0, ((axis[0] - a[0]) * d[0] + (axis[1] - a[1]) * d[1]) / (d[0] ** 2 + d[1] ** 2)),
      );
      const gap = Math.hypot(a[0] + d[0] * t - axis[0], a[1] + d[1] * t - axis[1]);
      expect(gap).toBeGreaterThan(0.02 + 0.01 - 2e-3);
    }
  });

  it('sweeps a fast collider across the substeps, pushing the cloth the way it moves', async () => {
    // The hanging chain's middle particle sits at x = 0, y = -0.2. A capsule along z touches it
    // from the left, then in one frame moves 0.1 to the right: its centre ends 0.02 past the
    // particle. Taken at once it would push the particle out on the left, the leg through the
    // cloth; swept, it pushes the particle ahead of it to the right.
    const capsuleAt = (x: number) => new Float32Array([x, -0.2, -1, 0.05, x, -0.2, 1, 0.05]);
    const capsule: ClothJson['colliders'] = [
      { node: 'Leg', shape: 'capsule', a: [-1, -0.2, -1], b: [-1, -0.2, 1], ra: 0.05, rb: 0.05 },
    ];
    const settle = 600;
    const { recorded } = await simulate(
      chainJson({}, capsule),
      capsuleAt(-1),
      settle + 2,
      (job, frame) => {
        job.previousColliders = job.colliders;
        job.colliders = capsuleAt(frame < settle ? -1 : frame === settle ? -0.06 : 0.04);
        if (frame === 0) job.previousColliders = job.colliders;
      },
      (world) => position(world, 2)[0],
    );
    expect(recorded[settle - 1]).toBeCloseTo(0, 2);
    expect(recorded[settle + 1]).toBeGreaterThan(0.04);
  });

  it('takes the overlap the rest pose is authored with as the garment shape, not a contact', async () => {
    // At rest the chain lies along +x, 0.1 apart; a capsule along z at its third particle
    // (x = 0.2) reaches 0.04 into it. Held to its animated shape, nothing pushes it out.
    const rest: AnimatedModel = {
      ...model,
      nodes: model.nodes!.map((n, i) => ({
        ...n,
        translation: i >= 2 && i <= 4 ? [0.1, 0, 0] : [0, 0, 0],
      })),
    };
    const capsule: ClothJson['colliders'] = [
      { node: 'Leg', shape: 'capsule', a: [0.2, 0, -1], b: [0.2, 0, 1], ra: 0.03, rb: 0.03 },
    ];
    let previous: number[] | undefined;
    const { world, recorded } = await simulate(
      chainJson({ restore: [1, 1, 1, 1], gravity: [0, 0, 0, 0] }, capsule),
      new Float32Array([0.2, 0, -1, 0.03, 0.2, 0, 1, 0.03]),
      300,
      undefined,
      (frame) => {
        const now = position(frame, 2);
        const moved = previous ? distance(now, previous) : 0;
        previous = now;
        return moved;
      },
      rest,
    );
    expect(distance(position(world, 2), [0.2, 0, 0])).toBeLessThan(1e-4);
    expect(Math.max(...recorded.slice(100))).toBeLessThan(1e-6);
  });

  it('drifts a hanging chain downwind as far as the chain takes the wind, and not at all in still air', async () => {
    const tipZ = async (influence: number, speed: number) => {
      const json = chainJson({ wind: { influence, randomScale: 0, synchronization: 1 } });
      const { rig, world } = await simulate(json, new Float32Array(0), 600, (job) => {
        job.wind.set([0, 0, speed, 0]);
      });
      return position(world, rig.particleCount - 1)[2];
    };
    expect(Math.abs(await tipZ(1, 0))).toBeLessThan(1e-4);
    expect(Math.abs(await tipZ(0, 10))).toBeLessThan(1e-4);
    const half = await tipZ(0.5, 10);
    const full = await tipZ(1, 10);
    expect(half).toBeGreaterThan(0.01);
    expect(full).toBeGreaterThan(half);
  });

  it('holds linked chains no farther apart than the animation has them, give or take the pleats', async () => {
    // Two chains side by side along +x, 0.1 apart in z: A weightless, B pulled toward +z
    const pair: AnimatedModel = {
      nodes: [
        node('Root', [1, 5]),
        node('A0', [2]),
        node('A1', [3]),
        node('A2', [4]),
        node('A3'),
        node('B0', [6]),
        node('B1', [7]),
        node('B2', [8]),
        node('B3'),
      ],
      roots: [0],
      meshes: [],
      instances: [],
    };
    const tipGap = async (linked: boolean) => {
      const base = chainJson({ drag: Array(8).fill(0.1), restore: Array(8).fill(0) }).cloths[0];
      const nodes = ['A0', 'A0/A1', 'A0/A1/A2', 'A0/A1/A2/A3'];
      const json: ClothJson = {
        schemaVersion: 1,
        colliders: [],
        cloths: [
          {
            ...base,
            nodes: [...nodes, ...nodes.map((n) => n.replaceAll('A', 'B'))],
            parents: [-1, 0, 1, 2, -1, 4, 5, 6],
            radius: Array(8).fill(0.01),
            gravity: [0, 0, 0, 0, 0, 9.8, 9.8, 9.8],
            gravityDirection: [0, 0, 1],
            worldMove: Array(8).fill(0),
            worldRotation: Array(8).fill(0),
            stiffness: Array(8).fill(1),
            links: linked
              ? [
                  [1, 5],
                  [2, 6],
                  [3, 7],
                ]
              : undefined,
          },
        ],
      };
      const rig = readClothRig(pair, json);
      const job = jobOf(rig, new Float32Array(0));
      for (let i = 0; i < rig.particleCount; i++) {
        const chainB = rig.node[i] >= 5;
        const depth = rig.node[i] - (chainB ? 5 : 1);
        job.anim.set(
          [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, depth * 0.1, 0, chainB ? 0.1 : 0, 1],
          i * 16,
        );
      }
      for (let frame = 0; frame < 300; frame++) {
        job.reset = frame === 0;
        await compute.run({ cloth: [job] });
      }
      const world = await read(clothOwner(job), 'world');
      const tipOf = (n: number) => position(world, Array.from(rig.node).indexOf(n));
      return { gap: distance(tipOf(4), tipOf(8)), aTipZ: tipOf(4)[2] };
    };
    const free = await tipGap(false);
    const linked = await tipGap(true);
    expect(free.gap).toBeGreaterThan(0.15);
    expect(linked.gap).toBeLessThan(0.1 * 1.3 + 2e-3);
    // A is drawn along by B
    expect(linked.aTipZ).toBeGreaterThan(0.02);
  });

  it('turns each bone to point at its simulated child', async () => {
    const { world } = await simulate(chainJson(), new Float32Array(0), 600);
    // Bone 1's x axis (its animated child direction) now points at particle 2
    const p1 = position(world, 1);
    const p2 = position(world, 2);
    const dir = [p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]];
    const length = Math.hypot(...dir);
    const xAxis = [world[16], world[17], world[18]];
    expect(xAxis[0] * dir[0] + xAxis[1] * dir[1] + xAxis[2] * dir[2]).toBeGreaterThan(
      length * 0.999,
    );
  });
});

describe('palette_patch.wgsl', () => {
  it('writes simulated matrix × inverse bind into the joint entries it names', async () => {
    const rig = readClothRig(model, chainJson());
    const job = jobOf(rig, new Float32Array(0));
    const translate = (x: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1];
    // Particle 1 patches joint 2 of a three-joint palette; the other entries keep the pose
    job.palettes = [
      {
        skinIndex: 0,
        skinKey: 's0',
        matrices: new Float32Array(48).fill(7),
        entries: new Uint32Array([1, 2]),
        inverseBinds: new Float32Array(translate(-0.5)),
      },
    ];
    await compute.run({ cloth: [job] });
    const world = await read(clothOwner(job), 'world');
    // A skin first uploaded writes its first buffer
    const palette = await read(instanceKey(job, 's0'), 'palette0');
    // world[1] × translate(-0.5): the rotation kept, the translation moved by -0.5 along it
    const m = world.subarray(16, 32);
    const expected = [
      ...m.subarray(0, 12),
      m[12] - 0.5 * m[0],
      m[13] - 0.5 * m[1],
      m[14] - 0.5 * m[2],
      1,
    ];
    expected.forEach((v, i) => expect(palette[32 + i]).toBeCloseTo(v, 5));
    expect(palette[0]).toBe(7);
    expect(palette[16]).toBe(7);
  });
});
