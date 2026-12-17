import { beforeEach, describe, expect, it } from 'vitest';
import { AirWaveComponent } from '../../../components/physics/AirWaveComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { WorldActionsComponent } from '../../../components/physics/WorldActionsComponent';
import { World } from '../../../core/ecs/World';
import { airBladeOf, createAirWaveEntity } from '../../../entities/areaEffects/airWave';
import { WaveComponent } from '../../../components/physics/WaveComponent';
import { RigidPropsComponent } from '../../../components/physics/RigidPropsComponent';
import { fieldOutput, outputBytes, POSE_FLOATS } from '../props/protocol';
import { registeredField } from '../props/main/registeredField';
import { ColliderComponent } from '../../../components/physics/ColliderComponent';
import { AirWaveSystem } from '../AirWaveSystem';
import { BurstSystem } from '../BurstSystem';
import { CollisionWorldSystem } from '../CollisionWorldSystem';

describe('the air blades', () => {
  let world: World;
  let flight: AirWaveSystem;
  const dt = 1 / 60;
  const ARC = [-1, 0, 0, 0, 0, 0.3, 1, 0, 0];
  const throwWave = (way: [number, number, number] = [0, 0, 1], height = 1) =>
    createAirWaveEntity(world, {
      ...airBladeOf(ARC, way, 'attack')!,
      anchor: [0, height, 0],
      unit: 1,
    });
  const waves = () => world.getEntitiesWithComponents([AirWaveComponent]);

  beforeEach(async () => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    flight = new AirWaveSystem();
    world.addSystem(new CollisionWorldSystem());
    world.addSystem(flight);
    world.addSystem(new BurstSystem());
    await world.initSystems();
    const floor = world.createEntity('object');
    floor.addComponent(
      world.createComponent(ColliderComponent, {
        shape3D: { kind: 'box', center: [0, -0.5, 0], halfExtents: [50, 0.5, 50] },
      }),
    );
    world.addEntity(floor);
    const scene = world.createEntity('object');
    scene.addComponent(new WorldActionsComponent());
    world.addEntity(scene);
    await world.updateRender(dt);
  });

  it('fly as entities of their own, the way they were thrown', async () => {
    const wave = throwWave();
    await world.updateRender(dt);
    expect(waves()).toHaveLength(1);
    const { position } = wave.getComponent<Transform3DComponent>(
      Transform3DComponent.componentName,
    );
    expect(position[2]).toBeGreaterThan(0);
  });

  it('go with the system that flies them', async () => {
    throwWave();
    await world.updateRender(dt);
    // As its bundle is removed
    world.removeSystem(AirWaveSystem.systemName);
    flight.destroy();
    expect(waves()).toHaveLength(0);
  });

  it('meet the ground with their collider and become a blast there, all they had left', async () => {
    const wave = throwWave([0, -1, 0], 0.6);
    const component = wave.getComponent<AirWaveComponent>(AirWaveComponent.componentName);
    const thrown = component.energy;
    for (let i = 0; i < 30 && waves().length > 0; i++) await world.updateRender(dt);
    expect(waves()).toHaveLength(0);
    const blasts = world.getEntitiesWithComponents([WaveComponent]);
    expect(blasts).toHaveLength(1);
    const blast = blasts[0].getComponent<WaveComponent>(WaveComponent.componentName);
    // A wave through the air, with what it had left, under what it was thrown with
    expect(blast.medium).toBe('air');
    expect(blast.energy).toBeGreaterThan(0);
    expect(blast.energy).toBeLessThan(thrown);
    const { position } = blasts[0].getComponent<Transform3DComponent>(
      Transform3DComponent.componentName,
    );
    expect(position[1]).toBeCloseTo(0, 1);
    expect(thrown).toBeGreaterThan(0);
  });

  it('spend energy on each prop they sweep over, once', async () => {
    const field = world.createEntity('object');
    const count = 4;
    const props = world.createComponent(RigidPropsComponent, {
      unit: 1,
      kinds: [
        {
          id: 'leaf',
          halfExtents: [0.05, 0.001, 0.05],
          mass: 0.01,
          air: 'plate',
          material: {} as never,
        },
      ],
      props: Array.from({ length: count }, (_, i) => ({
        kind: 0,
        position: [-0.6 + 0.4 * i, 1, 1] as [number, number, number],
        rotation: [0, 0, 0, 1] as [number, number, number, number],
      })),
    }) as RigidPropsComponent;
    const output = fieldOutput(new SharedArrayBuffer(outputBytes(count)), count);
    const registered = registeredField(
      1,
      output,
      new Float32Array(count * POSE_FLOATS),
      1,
      undefined,
      () => {},
    );
    props.props.forEach((prop, i) => {
      registered.to.set([...prop.position, ...prop.rotation, 1], i * POSE_FLOATS);
      registered.places.moved(i);
    });
    props.field = registered;
    field.addComponent(props);
    world.addEntity(field);
    const wave = throwWave();
    const component = wave.getComponent<AirWaveComponent>(AirWaveComponent.componentName);
    const alone = throwWave([0, 0, -1]);
    const free = alone.getComponent<AirWaveComponent>(AirWaveComponent.componentName);
    for (let i = 0; i < 10; i++) await world.updateRender(dt);
    expect(component.hit.size).toBe(count);
    expect(free.hit.size).toBe(0);
    // Each m·v² at its speed: it has less left than the one that met none
    expect(component.energy).toBeLessThan(free.energy);
  });
});
