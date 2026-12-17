import { GLTF_DEFAULT_MATERIAL } from '@renderer/assets/GltfModel';
import { vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { AirFlowComponent, type AirFlowField } from '../../../components/physics/AirFlowComponent';
import { PhysicsZoneComponent } from '../../../components/physics/PhysicsZoneComponent';
import { CastEffectsComponent } from '../../../components/combat/CastEffectsComponent';
import { RigidPropsComponent } from '../../../components/physics/RigidPropsComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { createRigidProps } from '../../../entities/rigidProps';
import { airFlowDensity, airFlowVelocity } from '../airFlow';
import { FlowGusts, flowGust } from '../propAir';
import { propTestWorld } from './propTestWorld';

// A grid of `n`³ cells of `cell` metres at `origin` (world units), its faces set by `velocity`
// (m/s, at a face's center in metres from the grid's corner)
function grid(
  n: number,
  cell: number,
  unit: number,
  origin: [number, number, number],
  velocity: (axis: number, p: [number, number, number]) => number,
): AirFlowField {
  const faces = (axis: number) => {
    const size = [n, n, n];
    size[axis]++;
    const out = new Float64Array(size[0] * size[1] * size[2]);
    for (let k = 0; k < size[2]; k++) {
      for (let j = 0; j < size[1]; j++) {
        for (let i = 0; i < size[0]; i++) {
          const p: [number, number, number] = [
            (i + 0.5) * cell,
            (j + 0.5) * cell,
            (k + 0.5) * cell,
          ];
          p[axis] -= 0.5 * cell;
          out[i + size[0] * (j + size[1] * k)] = velocity(axis, p);
        }
      }
    }
    return out;
  };
  return {
    unit,
    origin,
    cellSize: cell,
    nx: n,
    ny: n,
    nz: n,
    u: faces(0),
    v: faces(1),
    w: faces(2),
    density: new Float64Array(n ** 3).fill(1.1),
    wind: [2, 0, 0],
    ambientDensity: 1.2,
  };
}

describe('the air flow as the props read it', () => {
  it('interpolates a linear flow exactly inside the grid, in world units', () => {
    const unit = 4;
    const origin: [number, number, number] = [1, -2, 0.5];
    const field = grid(6, 0.1, unit, origin, (axis, p) => [0.5 + p[1], -p[0], 2 * p[2]][axis]);
    const out = vec3.create();
    const at: [number, number, number] = [0.27, 0.31, 0.33];
    airFlowVelocity(out, field, [
      origin[0] + at[0] * unit,
      origin[1] + at[1] * unit,
      origin[2] + at[2] * unit,
    ]);
    expect(out[0]).toBeCloseTo((0.5 + at[1]) * unit, 6);
    expect(out[1]).toBeCloseTo(-at[0] * unit, 6);
    expect(out[2]).toBeCloseTo(2 * at[2] * unit, 6);
    expect(airFlowDensity(field, [origin[0] + 0.1, origin[1] + 0.1, origin[2] + 0.1])).toBe(1.1);
  });

  it('gusts below the cells of the grid: none in a uniform flow aloft, κ·|u| along the floor', () => {
    const scratch = [vec3.create(), vec3.create(), vec3.create()];
    const field = grid(10, 0.5, 1, [-2.5, 0, -2.5], (axis) => (axis === 0 ? 2 : 0));
    expect(flowGust(field, [0, 2.5, 0], scratch)).toBeCloseTo(0, 6);
    // On the floor: the shear of 2 m/s over the still floor half a cell under the grid's first
    // value, times a mixing length of κ·half a cell
    expect(flowGust(field, [0, 0.01, 0], scratch)).toBeCloseTo(0.41 * 2, 6);
  });

  it('gusts with the strain of a shear the grid resolves', () => {
    const scratch = [vec3.create(), vec3.create(), vec3.create()];
    // u = 4·y m/s: a simple shear, |S| = 4 /s
    const field = grid(10, 0.5, 1, [-2.5, 0, -2.5], (axis, p) => (axis === 0 ? 4 * p[1] : 0));
    expect(flowGust(field, [0, 2.5, 0], scratch)).toBeCloseTo(0.41 * 0.25 * 4, 6);
  });

  it('gusts at a cell center as at that point, its strain read off the faces once per cell', () => {
    const scratch = [vec3.create(), vec3.create(), vec3.create()];
    const unit = 2;
    const origin: [number, number, number] = [1, 0, -1];
    const field = grid(
      6,
      0.25,
      unit,
      origin,
      (axis, p) => Math.sin(3 * p[0] + axis) * Math.cos(2 * p[1]) + p[2] * p[(axis + 1) % 3],
    );
    const gusts = new FlowGusts();
    gusts.renew(field);
    const h = 0.25 * unit;
    for (let i = 1; i < 5; i++) {
      for (let j = 2; j < 5; j++) {
        for (let k = 1; k < 5; k++) {
          const p = [
            origin[0] + (i + 0.5) * h,
            origin[1] + (j + 0.5) * h,
            origin[2] + (k + 0.5) * h,
          ];
          const velocity = airFlowVelocity(vec3.create(), field, p);
          expect(gusts.at(p, velocity)).toBeCloseTo(flowGust(field, p, scratch), 6);
        }
      }
    }
  });

  it('is the wind and the ambient air beyond the grid', () => {
    const field = grid(4, 0.1, 2, [0, 0, 0], () => 5);
    const out = airFlowVelocity(vec3.create(), field, [-1, 0.2, 0.2]);
    expect([...out]).toEqual([4, 0, 0]);
    expect(airFlowDensity(field, [0.2, 5, 0.2])).toBe(1.2);
  });

  it('holds a falling leaf up in a rising flow', async () => {
    const heights: number[] = [];
    for (const rising of [0, 3]) {
      const t = await propTestWorld();
      const air = t.world.createEntity('object');
      const flow = new AirFlowComponent();
      flow.field = grid(10, 0.5, 1, [-2.5, 0, -2.5], (axis) => (axis === 1 ? rising : 0));
      air.addComponent(flow);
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
        props: [{ kind: 0, position: [0, 2, 0], rotation: [0, 0, 0, 1] }],
      });
      const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
      await t.run(1.5);
      heights.push(t.present(field)[0].translation().y);
    }
    // Still air lets it fall to the floor; air rising faster than it falls carries it up
    expect(heights[0]).toBeLessThan(0.1);
    expect(heights[1]).toBeGreaterThan(2);
  });

  it('lifts a heap of leaves once its wind passes the lift, and not before', async () => {
    const lifted: number[] = [];
    for (const wind of [1, 4]) {
      const t = await propTestWorld();
      const air = t.world.createEntity('object');
      const flow = new AirFlowComponent();
      air.addComponent(flow);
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
      expect(piled).toBeGreaterThan(40);
      flow.field = grid(10, 0.5, 1, [-2.5, 0, -2.5], (axis) => (axis === 0 ? wind : 0));
      await t.run(0.5);
      lifted.push(piled - field.stats!.piled);
    }
    // Under the lift speed the heap holds; over it its top layers go with the wind: more than
    // one layer of its six leaves. How many more follows the order the flying leaves are worked
    // through, which no law fixes
    expect(lifted[0]).toBe(0);
    expect(lifted[1]).toBeGreaterThan(6);
  });

  it('kicks every leaf of a heap within its column at once, in still air', async () => {
    const t = await propTestWorld();
    const air = t.world.createEntity('object');
    const flow = new AirFlowComponent();
    air.addComponent(flow);
    air.addComponent(new PhysicsZoneComponent({ level: 'simulated', region: 'airGrid' }));
    t.world.addEntity(air);
    const leaves = (x: number) =>
      Array.from({ length: 60 }, (_, i) => ({
        kind: 0,
        position: [x + ((i % 6) - 2.5) * 0.06, 0.02 + 0.01 * Math.floor(i / 6), 0] as [
          number,
          number,
          number,
        ],
        rotation: [0, 0, 0, 1] as [number, number, number, number],
      }));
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
      // One heap inside the column, one beyond it
      props: [...leaves(0), ...leaves(3)],
    });
    const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
    field.modules = { heap: { cellSize: 0.08, bulk: 1 }, clusters: true, crowd: true };
    await t.run(2);
    const piled = field.stats!.piled;
    expect(piled).toBeGreaterThan(100);
    flow.field = grid(10, 0.5, 1, [-2.5, 0, -2.5], () => 0);
    t.actions.dealt.push({
      kind: 'kick',
      shape: { kind: 'cylinder', base: [0, 0, 0], radius: 1, height: 2 },
      velocity: [0, 8, 0],
      spread: 0,
      ballistic: false,
      serial: ++t.actions.serial,
    });
    await t.run(0.05);
    // The whole heap in the column leaves it, the bottom layer with the top; the other stays
    expect(piled - field.stats!.piled).toBeGreaterThan(55);
    expect(field.stats!.piled).toBeGreaterThan(40);
    // Thrown up: a leaf's drag slows it fast, but it has risen well clear of the ground
    // How high each leaf is: its body's height, or its pose, flying without one
    const { rows } = t.field(field).modules!;
    const heights = () =>
      t.bodies(field).map((body, i) => (body ? body.translation().y : rows.pose[i * 7 + 1]));
    expect(heights().filter((y) => y > 0.2).length).toBeGreaterThan(5);
    // Read once: a later frame kicks nothing again
    await t.run(0.3);
    const before = heights();
    await t.run(1 / 60);
    expect(heights().every((y, i) => (y - before[i]) * 60 < 6)).toBe(true);
  });

  it('gathers by an attractor whether the air is simulated or not: a body force needs no air', async () => {
    const gathered: number[] = [];
    for (const simulated of [false, true]) {
      const t = await propTestWorld();
      const air = t.world.createEntity('object');
      const flow = new AirFlowComponent();
      air.addComponent(flow);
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
        props: Array.from({ length: 24 }, (_, i) => ({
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
      if (simulated) flow.field = grid(10, 0.5, 1, [-2.5, 0, -2.5], () => 0);
      const caster = t.world.createEntity('object');
      caster.addComponent(t.world.createComponent(Transform3DComponent, { position: [0, 0, 0] }));
      const strikes = t.world.createComponent(
        CastEffectsComponent,
        undefined,
      ) as CastEffectsComponent;
      caster.addComponent(strikes);
      t.world.addEntity(caster);
      strikes.active.push({
        effect: {
          kind: 'lay',
          center: 'caster',
          above: 0.5,
          effect: {
            kind: 'field',
            region: { kind: 'cylinder', base: [0, -0.5, 0], radius: 1, height: 1 },
            law: { kind: 'radial', strength: -4 * 9.81, core: 0.1 },
            damping: 2,
            seconds: 3,
          },
        },
        seconds: 3,
        dealt: false,
      });
      await t.run(0.5);
      gathered.push(field.stats!.clusters);
    }
    expect(gathered).toEqual([1, 1]);
  });
});
