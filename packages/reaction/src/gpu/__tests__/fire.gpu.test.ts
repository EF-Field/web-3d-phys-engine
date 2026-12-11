import { FieldStage } from '@renderer/webGPU/renderer/compute/fields/FieldStage';
import { HeadlessCompute } from '@renderer/webGPU/renderer/compute/HeadlessCompute';
import { beforeAll, describe, expect, it } from 'vitest';
import { createAirGrid, settleAir } from '../../air/air';
import { STANDARD_CONTENT } from '../../content/standard';
import { createBody } from '../../core/body';
import { createAir as createMedium } from '../../core/medium';
import { compileRules } from '../../core/rules';
import { ReactionMediumComponent } from '../../ecs/ReactionMediumComponent';
import { ReactionSystem } from '../../ecs/ReactionSystem';
import { ReactiveBodyComponent } from '../../ecs/ReactiveBodyComponent';

// A fire as the reaction system runs it, in an air that keeps books of its own: on the CPU and
// as the GPU steps it, whose copy the bodies act on is frames behind.

const rules = compileRules(STANDARD_CONTENT);

let compute: HeadlessCompute;

beforeAll(async () => {
  compute = await HeadlessCompute.create(() => [new FieldStage()]);
});

/**
 * A heap of dry leaves in cells small against its fire, the lowest lit. The GPU's copies come
 * back `every` frames, those of the frames between with them.
 */
async function burnHeap(gpu: boolean, id: number, every = 1) {
  const air = createAirGrid(rules, {
    size: [12, 8, 4],
    cellSize: 0.035,
    origin: [-0.16, 0, -0.07],
    open: { sides: true, top: true },
    atmosphere: {
      temperature: 293.15,
      pressure: 101325,
      composition: { nitrogen: 0.79, oxygen: 0.21 },
      humidity: { water: 0.5 },
    },
  });
  settleAir(rules, air);
  const scene = new ReactionMediumComponent({
    rules,
    medium: createMedium(rules.substances.length),
  });
  scene.air = air;
  scene.airOnGpu = gpu;
  const leaves = Array.from({ length: 7 }, (_, k) => {
    const leaf = new ReactiveBodyComponent({
      body: createBody(rules, {
        parts: [{ substance: 'wood', mass: 1e-3 }],
        temperature: 293.15,
        area: 5e-3,
      }),
    });
    leaf.base = [0.009 * k, 0.002 * k, 0];
    leaf.gap = 1e-3;
    return leaf;
  });
  leaves[0].sources = [{ kind: 'bath', temperature: 973.15, conductance: 60 }];
  const entities = [scene, ...leaves].map((component) => ({
    tryGetComponent: (type: { componentName: string }) =>
      (component.constructor as unknown as { componentName: string }).componentName ===
      type.componentName
        ? component
        : undefined,
  }));
  const system = new ReactionSystem();
  system.setWorld({
    getEntitiesWithComponents: ([type]: { componentName: string }[]) =>
      entities.filter((entity) => entity.tryGetComponent(type)),
  } as unknown as Parameters<ReactionSystem['setWorld']>[0]);
  const late: (() => void)[] = [];
  let hottest = 0;
  let coldest = Infinity;
  for (let i = 0; i < 540; i++) {
    system.update(1 / 60);
    const job = scene.airField?.frame(id);
    if (job?.readback) {
      const { done } = job.readback;
      job.readback.done = (state) => {
        const copy = state.slice();
        late.push(() => done(copy));
      };
    }
    if (job) await compute.run({ fields: [job] });
    await new Promise((resolve) => setTimeout(resolve));
    if (i % every === 0) for (const receive of late.splice(0)) receive();
    for (let c = 0; c < air.cells; c++) {
      hottest = Math.max(hottest, air.temperature[c]);
      coldest = Math.min(coldest, air.temperature[c]);
    }
  }
  return { air, leaves, hottest, coldest };
}

describe('a heap of leaves burning in the air', () => {
  const cases = [
    { name: 'on the CPU', gpu: false, every: 1 },
    { name: 'on the GPU', gpu: true, every: 1 },
    // What the bodies asked is answered frames later, several frames' askings at once
    { name: 'on the GPU with copies that come back late', gpu: true, every: 5 },
  ];
  cases.forEach(({ name, gpu, every }, index) => {
    it(`burns no oxygen the cells did not give, ${name}`, async () => {
      const { air, leaves, hottest, coldest } = await burnHeap(gpu, index + 1, every);
      // Every leaf has flamed: what is left of each is its char
      for (const leaf of leaves) expect(leaf.mass).toBeLessThan(0.4e-3);
      expect(air.ledger.unmet[rules.oxygen.index]).toBe(0);
      // No cell is hotter than burning in air can make it, and none is cooled by its fire
      expect(hottest).toBeGreaterThan(900);
      expect(hottest).toBeLessThan(2400);
      expect(coldest).toBeGreaterThan(290);
      for (const mass of air.masses) expect(mass).toBeGreaterThanOrEqual(0);
    });
  });
});
