import { GLTF_DEFAULT_MATERIAL } from '@renderer/assets/GltfModel';
import { mat4 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { RigidPropsComponent } from '../../../components/physics/RigidPropsComponent';
import { ActiveCameraTag } from '../../../components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '../../../components/rendering/camera/Camera3DComponent';
import { World } from '../../../core/ecs/World';
import { createRigidProps } from '../../../entities/rigidProps';
import { CollisionWorldSystem } from '../CollisionWorldSystem';
import { PropActionSystem } from '../PropActionSystem';
import type { PropBackend } from '../props/backend';
import {
  type FieldStats,
  MAX_STEPS,
  type PropInput,
  type PropOutput,
  STEP,
} from '../props/protocol';
import { PropWorldSystem } from '../props/main/PropWorldSystem';

const STILL: FieldStats = {
  piled: 0,
  flying: 0,
  clustered: 0,
  clusters: 0,
  moving: 0,
  sleeping: 0,
  queued: 0,
  carried: 0,
  packed: 0,
  slow: 0,
  speed: 0,
};

// A simulation that answers only when told to
class HeldBackend implements PropBackend {
  readonly inputs: PropInput[] = [];
  private answer: ((output: PropOutput) => void) | undefined;

  async init(): Promise<void> {}

  run(input: PropInput): Promise<PropOutput> {
    this.inputs.push(input);
    return new Promise((resolve) => (this.answer = resolve));
  }

  // `moved`: the fields the answer wrote the props of, over `stepped` seconds
  release(stepped = 0, moved: number[] = []): void {
    this.answer?.({
      stepped,
      callMs: 0,
      phases: { modules: 0, bodies: 0, shards: 0, world: 0, stages: {} },
      stats: moved.map((id) => ({ id, stats: STILL })),
      anomalies: [],
    });
    this.answer = undefined;
  }

  dispose(): void {}
}

const cubes = (world: World) =>
  createRigidProps(world, {
    label: 'cubes',
    unit: 1,
    kinds: [
      {
        id: 'cube',
        halfExtents: [0.1, 0.1, 0.1],
        mass: 1,
        air: 'body',
        material: GLTF_DEFAULT_MATERIAL,
      },
    ],
    props: [0, 1, 2].map(() => ({
      kind: 0,
      position: [0, 0, 0] as [number, number, number],
      rotation: [0, 0, 0, 1] as [number, number, number, number],
      dormant: true,
    })),
  });

async function heldWorld() {
  (World as unknown as { instance: World | null }).instance = null;
  const world = new World();
  const backend = new HeldBackend();
  const props = new PropWorldSystem(() => backend);
  // A tick a frame of the tests' 1/60 s frames
  props.rate = 60;
  world.addSystem(new CollisionWorldSystem());
  world.addSystem(new PropActionSystem());
  world.addSystem(props);
  await world.initSystems();
  return { world, backend, props };
}

describe('PropWorldSystem', () => {
  it('gathers what happens while the simulation is busy into its next call, losing nothing', async () => {
    const { world, backend, props } = await heldWorld();
    const entity = cubes(world);
    const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
    await world.updateRender(1 / 60);
    expect(backend.inputs).toHaveLength(1);
    expect(backend.inputs[0].fields.map((change) => change.kind)).toEqual(['add']);
    // Three frames while the first call is out
    for (const index of [0, 1, 2]) {
      props.placeProp(field, index, [index, 1, 0], [0, 0, 0, 1]);
      await world.updateRender(1 / 60);
    }
    expect(backend.inputs).toHaveLength(1);
    backend.release();
    await world.updateRender(1 / 60);
    expect(backend.inputs).toHaveLength(2);
    const next = backend.inputs[1];
    expect(next.commands.map((command) => command.kind === 'place' && command.index)).toEqual([
      0, 1, 2,
    ]);
    expect(next.dt).toBeCloseTo(4 / 60, 9);
  });

  it('gives a field taken from the pool by another entity a registration of its own', async () => {
    const { world, backend, props } = await heldWorld();
    const first = cubes(world);
    const old = first.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
    await world.updateRender(1 / 60);
    const oldId = props.fieldId(old);
    world.removeEntity(first);
    const reused = cubes(world).getComponent<RigidPropsComponent>(
      RigidPropsComponent.componentName,
    );
    expect(reused).toBe(old);
    expect(props.fieldId(reused)).toBeUndefined();
    backend.release();
    await world.updateRender(1 / 60);
    await world.updateRender(1 / 60);
    const changes = backend.inputs[1].fields;
    expect(changes.map((change) => [change.kind, change.id])).toEqual([
      ['remove', oldId],
      ['add', props.fieldId(reused)],
    ]);
    expect(props.fieldId(reused)).not.toBe(oldId);
  });

  it('steps whole ticks of its rate in simulated time, so a slower world calls less often', async () => {
    const { world, backend, props } = await heldWorld();
    cubes(world);
    props.rate = 30;
    const frames = async (count: number) => {
      for (let n = 0; n < count; n++) {
        await world.updateRender(1 / 60);
        backend.release();
        await Promise.resolve();
      }
    };
    await frames(60);
    expect(backend.inputs).toHaveLength(30);
    for (const input of backend.inputs) expect(input.dt).toBeCloseTo(1 / 30, 9);
    world.setTimeScale(0.25);
    await frames(60);
    expect(backend.inputs).toHaveLength(30 + 7);
    world.setTimeStopped(true);
    await frames(60);
    expect(backend.inputs).toHaveLength(37);
  });

  it('drops the time a slow call leaves it unable to step, owing no more than a tick', async () => {
    const { world, backend, props } = await heldWorld();
    cubes(world);
    props.rate = 30;
    await world.updateRender(1 / 30);
    expect(backend.inputs).toHaveLength(1);
    // A call a whole second long
    for (let n = 0; n < 60; n++) await world.updateRender(1 / 60);
    backend.release();
    await Promise.resolve();
    await world.updateRender(1 / 60);
    expect(backend.inputs).toHaveLength(2);
    expect(backend.inputs[1].dt).toBeCloseTo(MAX_STEPS * STEP, 9);
    expect(props.dropped).toBeGreaterThan(1 - MAX_STEPS * STEP - 1 / 30);
    backend.release();
    await Promise.resolve();
    // Less than a tick was kept owing: the call after steps a single tick
    await world.updateRender(1 / 60);
    expect(backend.inputs).toHaveLength(3);
    expect(backend.inputs[2].dt).toBeCloseTo(1 / 30, 9);
  });

  it('blends what a result moved in view, and draws what it moved out of view where it is', async () => {
    const { world, backend } = await heldWorld();
    const camera = world.createEntity('object');
    const lens = world.createComponent(Camera3DComponent, {
      target: [0, 0, -1],
    }) as Camera3DComponent;
    camera.addComponent(lens);
    camera.addComponent(world.createComponent(ActiveCameraTag, {}));
    world.addEntity(camera);
    const projection = mat4.perspective(mat4.create(), Math.PI / 3, 1, 0.1, 100);
    const look = mat4.lookAt(mat4.create(), [0, 0, 0], [0, 0, -1], [0, 1, 0]);
    lens.setViewProjectionMatrix(new Float32Array(mat4.multiply(mat4.create(), projection, look)));
    const component = cubes(world).getComponent<RigidPropsComponent>(
      RigidPropsComponent.componentName,
    );
    await world.updateRender(1 / 60);
    const field = component.field!;
    // Both ahead of the camera, then the second behind it
    field.output.poses.set([0, 0, -20, 0, 0, 0, 1, 1], 0);
    field.output.poses.set([0, 0, -30, 0, 0, 0, 1, 1], 8);
    field.output.written.set([2, 0, 1]);
    backend.release(1 / 60, [field.id]);
    await Promise.resolve();
    await world.updateRender(1 / 60);
    field.output.poses.set([6, 0, -20, 0, 0, 0, 1, 1], 0);
    field.output.poses.set([6, 0, 50, 0, 0, 0, 1, 1], 8);
    backend.release(6 / 60, [field.id]);
    await Promise.resolve();
    await world.updateRender(1 / 60);
    expect(field.shown[0]).toBeCloseTo(1, 5);
    expect(field.shown[8]).toBe(6);
    expect(field.shown[10]).toBe(50);
    expect(field.blending).toEqual([0]);
  });
});
