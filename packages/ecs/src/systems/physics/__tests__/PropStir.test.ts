import { GLTF_DEFAULT_MATERIAL } from '@renderer/assets/GltfModel';
import { describe, expect, it } from 'vitest';
import { AirFlowComponent, type AirFlowField } from '../../../components/physics/AirFlowComponent';
import { PhysicsZoneComponent } from '../../../components/physics/PhysicsZoneComponent';
import { RigidPropsComponent } from '../../../components/physics/RigidPropsComponent';
import { createRigidProps } from '../../../entities/rigidProps';
import { peel } from '../propAir';
import { propTestWorld } from './propTestWorld';

// A grid of `n`³ cells of `cell` metres at `origin` (world units), every face's velocity `speed`
// m/s up, every cell's density `density`
function rising(
  n: number,
  cell: number,
  origin: [number, number, number],
  speed: number,
  density: number,
): AirFlowField {
  const faces = (axis: number) => {
    const size = [n, n, n];
    size[axis]++;
    return new Float64Array(size[0] * size[1] * size[2]).fill(axis === 1 ? speed : 0);
  };
  return {
    unit: 1,
    origin,
    cellSize: cell,
    nx: n,
    ny: n,
    nz: n,
    u: faces(0),
    v: faces(1),
    w: faces(2),
    density: new Float64Array(n ** 3).fill(density),
    wind: [0, 0, 0],
    ambientDensity: 1.2,
  };
}

async function heapUnder(flow: (field: AirFlowComponent) => void) {
  const t = await propTestWorld();
  const air = t.world.createEntity('object');
  const component = new AirFlowComponent();
  air.addComponent(component);
  air.addComponent(new PhysicsZoneComponent({ level: 'simulated', region: 'airGrid' }));
  t.world.addEntity(air);
  const entity = createRigidProps(t.world, {
    label: 'leaves',
    unit: 1,
    kinds: [
      {
        id: 'leaf',
        halfExtents: [0.04, 0.001, 0.025],
        mass: 0.001,
        air: 'plate',
        material: GLTF_DEFAULT_MATERIAL,
      },
    ],
    props: Array.from({ length: 60 }, (_, i) => ({
      kind: 0,
      position: [((i % 6) - 2.5) * 0.06, 0.02 + 0.01 * Math.floor(i / 6), 0] as [
        number,
        number,
        number,
      ],
      rotation: [0, 0, 0, 1] as [number, number, number, number],
    })),
  });
  const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
  field.modules = { heap: { cellSize: 0.08, bulk: 1 }, clusters: true, crowd: true };
  await t.run(2);
  const piled = field.stats!.piled;
  flow(component);
  return { t, field, piled };
}

describe('the air peeling a heap', () => {
  it('peels the heap away in a strong rising flow', async () => {
    const { t, field, piled } = await heapUnder((c) => {
      c.field = rising(10, 0.5, [-2.5, 0, -2.5], 8, 1.2);
    });
    expect(piled).toBeGreaterThan(50);
    await t.run(0.5);
    expect(field.stats!.piled).toBeLessThan(piled);
  });

  it('peels nothing, and the simulation goes on, where the density reads as no number', async () => {
    const { t, field, piled } = await heapUnder((c) => {
      c.field = rising(10, 0.5, [-2.5, 0, -2.5], 8, Number.NaN);
    });
    expect(piled).toBeGreaterThan(50);
    await t.run(0.5);
    expect(t.props.stepped).toBeGreaterThan(0);
    expect(field.stats!.piled).toBe(piled);
  });

  it('has a peel time that is a number or Infinity for any air, never NaN', () => {
    const leaf = {
      halfExtents: [0.012, 0.0005, 0.008] as [number, number, number],
      mass: 3e-5,
      air: 'plate' as const,
    };
    const airs: [number, number, number][] = [
      [0, 0, 0],
      [0, -3, 0],
      [2, 0, 0],
      [0, 1.2, 0],
      [Number.NaN, 0, 0],
      [0, Number.NaN, 0],
    ];
    for (const air of airs) {
      for (const density of [0, 1.2, Number.NaN]) {
        for (const scale of [0, 1]) {
          for (const layer of [0, 0.006]) {
            const { time, speed } = peel(leaf, scale, air, layer, density);
            expect(Number.isNaN(time)).toBe(false);
            expect(Number.isNaN(speed)).toBe(false);
          }
        }
      }
    }
    // A lift just short of the weight peels nothing; past it, a finite time
    expect(peel(leaf, 1, [0, 0.9, 0], 0.006).time).toBe(Infinity);
    expect(peel(leaf, 1, [0, 1.2, 0], 0.006).time).toBeLessThan(0.2);
  });
});
