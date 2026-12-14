import { beforeEach, describe, expect, it } from 'vitest';
import { AirWaveComponent } from '../../../components/physics/AirWaveComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { WorldActionsComponent } from '../../../components/physics/WorldActionsComponent';
import { World } from '../../../core/ecs/World';
import { airWaveOf, createAirWaveEntity } from '../../../entities/areaEffects/airWave';
import { ColliderComponent } from '../../../components/physics/ColliderComponent';
import { AirWaveSystem } from '../AirWaveSystem';
import { CollisionWorldSystem } from '../CollisionWorldSystem';

describe('the air waves', () => {
  let world: World;
  let flight: AirWaveSystem;
  const dt = 1 / 60;
  const throwWave = () =>
    createAirWaveEntity(world, {
      ...airWaveOf([0, 0, 0, 2, 0, 0], [0, 0, 6], 12, 1, 0.5)!,
      anchor: [0, 1, 0],
      unit: 1,
    });
  const waves = () => world.getEntitiesWithComponents([AirWaveComponent]);

  beforeEach(async () => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    flight = new AirWaveSystem();
    world.addSystem(new CollisionWorldSystem());
    world.addSystem(flight);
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

  it('meet the ground with their collider, and turn back off it on its surface', async () => {
    const wave = createAirWaveEntity(world, {
      ...airWaveOf([0, 0, 0, 2, 0, 0], [0, -6, 2], 12, 1, 0.5)!,
      anchor: [0, 0.6, 0],
      unit: 1,
    });
    const component = wave.getComponent<AirWaveComponent>(AirWaveComponent.componentName);
    const { position } = wave.getComponent<Transform3DComponent>(
      Transform3DComponent.componentName,
    );
    for (let i = 0; i < 30 && component.bounced === 0; i++) await world.updateRender(dt);
    expect(component.bounced).toBe(1);
    expect(component.velocity[1]).toBeGreaterThan(0);
    // Its arc stands a radius above the ground it rests on
    expect(position[1]).toBeGreaterThan(component.radius * 0.9);
  });
});
