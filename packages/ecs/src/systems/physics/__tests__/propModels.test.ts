import { loadKernels } from '@kernels/load';
import type { KernelModule } from '@kernels/module';
import { GLTF_DEFAULT_MATERIAL } from '@renderer/assets/GltfModel';
import RAPIER from '@dimforge/rapier3d-simd/rapier.js';
import { vec3 } from 'gl-matrix';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { AirFlowComponent } from '../../../components/physics/AirFlowComponent';
import type { AirFlowGrid } from '../airFlow';
import { PhysicsZoneComponent } from '../../../components/physics/PhysicsZoneComponent';
import { SIMPLE_PHYSICS } from '../../../components/physics/SimplePhysicsComponent';
import {
  type RigidPropKind,
  RigidPropsComponent,
} from '../../../components/physics/RigidPropsComponent';
import { createRigidProps } from '../../../entities/rigidProps';
import { PropFacts, type PropSweep } from '../props/facts/facts';
import {
  type PropModel,
  PropModels,
  SimplePropModel,
  SimulatedPropModel,
} from '../props/models/models';
import { flowBytes, type FlowInput, type PropInput } from '../props/protocol';
import { type PropTestWorld, propTestWorld } from './propTestWorld';

const UNIT = 4;
const LEAF: RigidPropKind = {
  id: 'leaf',
  halfExtents: [0.04, 0.001, 0.025],
  mass: 0.001,
  air: 'plate',
  material: GLTF_DEFAULT_MATERIAL,
};

// A blade along y through the origin, moving at `velocity`, of `mass` kg
function blade(velocity: [number, number, number], mass: number): PropSweep {
  return {
    mass,
    tier: 'attack',
    bladeAt: (point, target, out, along) => {
      vec3.copy(target, point);
      vec3.copy(out, velocity);
      if (along) vec3.set(along, 0, 1, 0);
    },
  } as unknown as PropSweep;
}

describe('the levels of physics, one prop at a time', () => {
  let facts: PropFacts;
  let kernels: KernelModule;

  beforeAll(async () => {
    facts = new PropFacts(RAPIER);
    kernels = await loadKernels();
  });

  it('simple: a blade carries what it hits on at its share of its speed and lifts it', () => {
    const out = new Float32Array(3);
    const model = new SimplePropModel(facts, kernels);
    model.config = {
      ...SIMPLE_PHYSICS,
      sweep: { ...SIMPLE_PHYSICS.sweep, attack: { transfer: 0.5, lift: 1 } },
    };
    model.strike(out, 0, blade([10, 0, 0], 2), [0, 0, 0], 0.001, UNIT);
    expect(Array.from(out)).toEqual([5, UNIT, 0]);
  });

  it('simulated: a blade hits a leaf at rest as a heavy body hits a light one', () => {
    const model: PropModel = new SimulatedPropModel(facts, kernels);
    const out = new Float32Array(3);
    model.strike(out, 0, blade([10, 0, 0], 2), [0, 0, 0], 0.001, UNIT);
    // (1 + e)·M/(M + m) of the blade's speed, along the way it moves, and no lift of its own
    expect(out[0]).toBeCloseTo(1.2 * (2 / 2.001) * 10, 4);
    expect(out[1]).toBe(0);
    expect(out[2]).toBe(0);
  });

  it('simulated: a leaf already outrunning the blade is not hit, nor by a blade of no mass', () => {
    const model: PropModel = new SimulatedPropModel(facts, kernels);
    const ahead = Float32Array.of(12, 0, 0);
    model.strike(ahead, 0, blade([10, 0, 0], 2), [0, 0, 0], 0.001, UNIT);
    expect(Array.from(ahead)).toEqual([12, 0, 0]);
    const out = new Float32Array(3);
    model.strike(out, 0, blade([10, 0, 0], 0), [0, 0, 0], 0.001, UNIT);
    expect(Array.from(out)).toEqual([0, 0, 0]);
  });

  it('simulated: what slides along the blade is carried by friction only, up to its share', () => {
    const model: PropModel = new SimulatedPropModel(facts, kernels);
    const out = new Float32Array(3);
    model.strike(out, 0, blade([10, 10, 0], 2), [0, 0, 0], 0.001, UNIT);
    const along = 1.2 * (2 / 2.001) * 10;
    expect(out[0]).toBeCloseTo(along, 4);
    expect(out[1]).toBeCloseTo(0.4 * along, 4);
  });

  it('simulated: a body part pushes only what it moves into, from where it touches', () => {
    const model: PropModel = new SimulatedPropModel(facts, kernels);
    const foot = {
      center: vec3.fromValues(0, 0, 0),
      radius: 1,
      velocity: vec3.fromValues(2, 1, 0),
    };
    expect(model.pushes(foot, [0.5, 0, 0])).toBe(true);
    expect(model.pushes(foot, [-0.5, 0, 0])).toBe(false);
    const out = new Float32Array(3);
    model.shove(out, 0, foot, [0.5, 0, 0], UNIT);
    // Along the contact the foot's 2 m/s and the leaf's rebound; across it friction drags it up
    expect(out[0]).toBeCloseTo(2.4, 5);
    expect(out[1]).toBeCloseTo(0.96, 5);
  });

  it('frees a heap by a pull upward past its weight at either level, and sideways only simulated', () => {
    const g = 9.81;
    expect(new SimplePropModel(facts, kernels).frees([0, 10, 0], g)).toBe(true);
    expect(new SimplePropModel(facts, kernels).frees([8, 0, 0], g)).toBe(false);
    expect(new SimulatedPropModel(facts, kernels).frees([8, 0, 0], g)).toBe(true);
    expect(new SimulatedPropModel(facts, kernels).frees([4, 0, 0], g)).toBe(false);
  });

  it('the simulated air going gives back all the kernel memory it took', async () => {
    const own = await loadKernels();
    const held = new Set<unknown>();
    const take = own.take.bind(own);
    const release = own.release.bind(own);
    vi.spyOn(own, 'take').mockImplementation((bytes) => {
      const block = take(bytes);
      held.add(block);
      return block;
    });
    vi.spyOn(own, 'release').mockImplementation((block) => {
      // No block goes back twice
      expect(held.delete(block)).toBe(true);
      release(block);
    });
    const models = new PropModels(facts, own);
    const before = held.size;
    const grid: AirFlowGrid = { unit: UNIT, origin: [0, 0, 0], cellSize: 0.5, nx: 4, ny: 4, nz: 4 };
    const flow: FlowInput = {
      ...grid,
      buffer: new SharedArrayBuffer(flowBytes(grid)),
      wind: [2, 0, 0],
      ambientDensity: 1.2,
    };
    const call = (air: FlowInput | undefined) =>
      models.take({ simple: SIMPLE_PHYSICS, zones: [], flow: air } as unknown as PropInput);
    const points = new Float64Array(96).fill(-1);
    const slots = Int32Array.from({ length: 32 }, (_, i) => i);
    for (let round = 0; round < 2; round++) {
      call(flow);
      const out = new Float32Array(96);
      // More rows than it began with
      models.simulated!.air.velocities(out, points, slots, 32, 0, facts.eddies(UNIT));
      expect(out[0]).toBeCloseTo(2 * UNIT, 5);
      expect(held.size).toBeGreaterThan(before);
      call(undefined);
      expect(held.size).toBe(before);
    }
  });
});

describe('a blade through a heap, at each level', () => {
  // A still air over the heap, cells of `cell` metres, `n` a side about the origin
  const stillAir = (n: number, cell: number): AirFlowComponent => {
    const flow = new AirFlowComponent();
    const side = n * cell * UNIT;
    flow.field = {
      unit: UNIT,
      origin: [-side / 2, -cell * UNIT, -side / 2],
      cellSize: cell,
      nx: n,
      ny: n,
      nz: n,
      u: new Float32Array((n + 1) * n * n),
      v: new Float32Array(n * (n + 1) * n),
      w: new Float32Array(n * n * (n + 1)),
      density: new Float32Array(n ** 3).fill(1.2),
      wind: [0, 0, 0],
      ambientDensity: 1.2,
    };
    return flow;
  };

  const heap = async (t: PropTestWorld) => {
    const entity = createRigidProps(t.world, {
      label: 'leaves',
      unit: UNIT,
      kinds: [LEAF],
      props: Array.from({ length: 16 }, (_, i) => ({
        kind: 0,
        position: [(i % 4) * 0.5, 0.2, Math.floor(i / 4) * 0.5] as [number, number, number],
        rotation: [0, 0, 0, 1] as [number, number, number, number],
      })),
    });
    const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
    field.modules = {
      heap: { cellSize: 2 * LEAF.halfExtents[0] * UNIT, bulk: 3 },
      clusters: true,
      crowd: true,
    };
    await t.run(4);
    return field;
  };

  for (const level of ['simple', 'simulated'] as const) {
    it(`${level}: knocks the leaves in the swept volume out along the blade's way`, async () => {
      const t = await propTestWorld([], UNIT);
      if (level === 'simulated') {
        const air = t.world.createEntity('object');
        air.addComponent(stillAir(8, 0.5));
        air.addComponent(new PhysicsZoneComponent({ level, region: 'airGrid' }));
        t.world.addEntity(air);
      }
      const field = await heap(t);
      const { modules } = t.field(field);
      const { pose } = modules!.rows;
      expect(modules!.heap!.size).toBe(16);
      // A blade standing through the row at x = 0.75, across it along z at 30 m/s in a frame
      // Where each leaf is along z, world units: in its heap, flying or a body of its own
      const along = () =>
        Array.from({ length: 16 }, (_, i) => {
          const body = t.bodies(field)[i];
          if (body) return body.translation().z;
          return pose[i * 7 + 2];
        });
      const before = along();
      const x = 0.75;
      t.actions.dealt.push({
        kind: 'sweep',
        strike: 1,
        mass: 2,
        tier: 'attack',
        before: [x, 0, -1, x, 4, -1],
        from: [x, 0, 1],
        to: [x, 4, 1],
        radius: 0.3,
        dt: 1 / 60,
        serial: ++t.actions.serial,
      });
      await t.run(0.1);
      const struck = along()
        .map((z, i) => ({ z, i }))
        .filter(({ i }) => Math.abs((i % 4) * 0.5 - x) <= 0.3 + 0.2 && before[i] <= 1);
      expect(struck.length).toBeGreaterThan(0);
      for (const { z, i } of struck) expect(z - before[i]).toBeGreaterThan(2);
    });
  }
});
