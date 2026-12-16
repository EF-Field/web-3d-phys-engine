import { GLTF_DEFAULT_MATERIAL } from '@renderer/assets/GltfModel';
import { describe, expect, it } from 'vitest';
import { AirFlowComponent } from '../../../components/physics/AirFlowComponent';
import { PhysicsZoneComponent } from '../../../components/physics/PhysicsZoneComponent';
import {
  type RigidPropKind,
  RigidPropsComponent,
} from '../../../components/physics/RigidPropsComponent';
import { createForceFieldEntity } from '../../../entities/areaEffects/forceField';
import { createRigidProps } from '../../../entities/rigidProps';
import { moduleView } from './moduleView';
import { propTestWorld } from './propTestWorld';

const LEAF: RigidPropKind = {
  id: 'leaf',
  halfExtents: [0.04, 0.001, 0.025],
  mass: 0.001,
  air: 'plate',
  material: GLTF_DEFAULT_MATERIAL,
};
const COUNT = 20000;
const WELL: [number, number, number] = [0, 2, 0];

// A ball of leaves an attractor holds at its well, 20 kg and some 0.57 m in radius, in still air
// worked out at the simulated level
async function held() {
  const t = await propTestWorld([], 1);
  const world = t.world;
  const air = world.createEntity('object');
  const flow = new AirFlowComponent();
  const n = 8;
  const faces = (axis: number) => {
    const size = [n, n, n];
    size[axis]++;
    return new Float64Array(size[0] * size[1] * size[2]);
  };
  flow.field = {
    unit: 1,
    origin: [-8, -2, -8],
    cellSize: 2,
    nx: n,
    ny: n,
    nz: n,
    u: faces(0),
    v: faces(1),
    w: faces(2),
    density: new Float64Array(n ** 3).fill(1.2),
    wind: [0, 0, 0],
    ambientDensity: 1.2,
  };
  air.addComponent(flow);
  air.addComponent(new PhysicsZoneComponent({ level: 'simulated', region: 'airGrid' }));
  world.addEntity(air);
  const entity = createRigidProps(world, {
    label: 'leaves',
    unit: 1,
    kinds: [LEAF],
    props: Array.from({ length: COUNT }, (_, i) => ({
      kind: 0,
      position: [
        ((i % 10) - 5) * 0.08 + 1,
        Math.floor(i / 100) * 0.01 + 2,
        ((Math.floor(i / 10) % 10) - 5) * 0.08,
      ] as [number, number, number],
      rotation: [0, 0, 0, 1] as [number, number, number, number],
    })),
  });
  const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
  field.modules = { heap: { cellSize: 0.08, bulk: 3 }, clusters: true, crowd: true };
  createForceFieldEntity(world, {
    at: WELL,
    region: { kind: 'sphere', center: [0, 0, 0], radius: 12 },
    law: { kind: 'radial', strength: -360, core: 0.5, falloff: 'inverseSquare' },
    damping: 0,
  });
  for (let s = 0; s < 6; s += 1 / 60) {
    await world.updateLogic(1 / 60);
    await world.updateRender(1 / 60);
  }
  const { clusters, flight } = moduleView(t.field(field).modules!);
  expect(clusters.list.find((cluster) => cluster.members.length > 0)!.members).toHaveLength(COUNT);
  /**
   * A fist of `mass` kg through the ball's middle at `speed` m/s, the world's time running at
   * `scale`. The most members a cluster is left with.
   */
  const punch = async (mass: number, speed: number, scale: number) => {
    const frame = scale / 60;
    for (let x = -1.5; x < 1.5;) {
      const next = x + speed * frame;
      t.actions.dealt.push({
        kind: 'sweep',
        strike: 1,
        mass,
        tier: 'attack',
        before: [x, WELL[1] - 0.1, 0, x, WELL[1] + 0.1, 0],
        from: [next, WELL[1] - 0.1, 0],
        to: [next, WELL[1] + 0.1, 0],
        radius: 0.1,
        dt: frame,
        serial: ++t.actions.serial,
      });
      x = next;
      await world.updateLogic(frame);
      await world.updateRender(frame);
    }
    return Math.max(0, ...clusters.list.map((cluster) => cluster.members.length));
  };
  return { flight, punch };
}

describe('a blow on a ball of leaves', () => {
  it.each([1, 0.5, 0.25])(
    'breaks the ball up where it outdoes what holds the ball, with time at %f',
    async (scale) => {
      const { flight, punch } = await held();
      // An ultimate's fist: more energy into the ball than brings its leaves out of the pull
      const left = await punch(70, 15, scale);
      expect(left).toBeLessThan(COUNT * 0.01);
      expect(flight.size).toBeGreaterThan(COUNT * 0.99);
    },
    60000,
  );

  it('drives a jet out of the ball and leaves the rest whole where what holds the ball outdoes it', async () => {
    const { flight, punch } = await held();
    const left = await punch(17.5, 15, 1);
    expect(left).toBeGreaterThan(COUNT * 0.2);
    expect(flight.size).toBeGreaterThan(COUNT * 0.4);
    expect(left + flight.size).toBe(COUNT);
  }, 60000);

  it('moves only what the fist meets when it comes too slowly to bring any out', async () => {
    const { punch } = await held();
    expect(await punch(70, 6, 1)).toBeGreaterThan(COUNT * 0.6);
  }, 60000);
});
