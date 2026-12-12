import { GLTF_DEFAULT_MATERIAL } from '@renderer/assets/GltfModel';
import { beforeEach, describe, expect, it } from 'vitest';
import { WeatherComponent } from '../../../components/environment/WeatherComponent';
import { PropEmitterComponent } from '../../../components/physics/PropEmitterComponent';
import { RigidPropsComponent } from '../../../components/physics/RigidPropsComponent';
import { ActiveCameraTag } from '../../../components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '../../../components/rendering/camera/Camera3DComponent';
import { InstanceRenderComponent } from '../../../components/rendering/InstanceRenderComponent';
import type { Entity } from '../../../core/ecs/Entity';
import type { World } from '../../../core/ecs/World';
import { createRigidProps } from '../../../entities/rigidProps';
import { PropEmitterSystem } from '../PropEmitterSystem';
import { type PropTestWorld, propTestWorld } from './propTestWorld';

const CAPACITY = 8;

describe('PropEmitterSystem', () => {
  let t: PropTestWorld;
  let world: World;
  let weather: WeatherComponent;
  let field: Entity;
  let emitter: PropEmitterComponent;

  beforeEach(async () => {
    t = await propTestWorld([new PropEmitterSystem()]);
    world = t.world;
    const sky = world.createEntity('object');
    weather = world.createComponent(WeatherComponent, {}) as WeatherComponent;
    sky.addComponent(weather);
    world.addEntity(sky);
    const camera = world.createEntity('object');
    camera.addComponent(world.createComponent(Camera3DComponent, { target: [0, 0, 0] }));
    camera.addComponent(world.createComponent(ActiveCameraTag, {}));
    world.addEntity(camera);
    field = createRigidProps(
      world,
      {
        label: 'leaves',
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
        props: Array.from({ length: CAPACITY }, () => ({
          kind: 0,
          position: [0, 0, 0] as [number, number, number],
          rotation: [0, 0, 0, 1] as [number, number, number, number],
          dormant: true,
        })),
      },
      [
        (emitter = world.createComponent(PropEmitterComponent, {
          source: 'leaves',
          rate: 10,
          size: [1, 1],
          radius: 2,
          height: 3,
          seed: 1,
        }) as PropEmitterComponent),
      ],
    );
  });

  const records = () => {
    const { records } = field.getComponent<InstanceRenderComponent>(
      InstanceRenderComponent.componentName,
    ).batches[0];
    if (records.kind !== 'upload') throw new Error('upload records expected');
    return records;
  };
  const bodies = () =>
    t.bodies(field.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName));

  it('keeps the field out of the world while the weather asks for none', async () => {
    for (let i = 0; i < 30; i++) await world.updateRender(1 / 30);
    expect(records().count).toBe(0);
    expect(bodies().every((body) => body === undefined)).toBe(true);
  });

  it('lets props fall at their rate, keeps them where they land, then reuses the oldest', async () => {
    weather.leavesFalling = true;
    emitter.rate = 5;
    // Five a second for half a second
    for (let i = 0; i < 15; i++) await world.updateRender(1 / 30);
    expect(records().count).toBe(2);
    expect(bodies().filter((body) => body !== undefined)).toHaveLength(2);
    const first = () => bodies()[0]!;
    expect(first().translation().y).toBeGreaterThan(0.5);

    weather.leavesFalling = false;
    for (let i = 0; i < 90; i++) await world.updateRender(1 / 30);
    expect(first().translation().y).toBeCloseTo(0.1, 1);
    expect(records().count).toBe(2);

    weather.leavesFalling = true;
    emitter.rate = 10;
    // Ten a second for a second: the field fills, and the oldest are let fall again
    for (let i = 0; i < 30; i++) await world.updateRender(1 / 30);
    expect(records().count).toBe(CAPACITY);
    expect(first().translation().y).toBeGreaterThan(0.5);
  });
});
