import { beforeEach, describe, expect, it } from 'vitest';
import { AirWaveComponent } from '../../../components/physics/AirWaveComponent';
import {
  dealAction,
  WorldActionsComponent,
} from '../../../components/physics/WorldActionsComponent';
import { World } from '../../../core/ecs/World';
import { airWaveOf } from '../../../entities/areaEffects/airWave';
import { AIR_WAVE_FLIGHT, airWaveSystems } from '../bundle';

describe('the air waves bundle', () => {
  let world: World;
  let out: WorldActionsComponent;
  const dt = 1 / 60;
  const throwWave = () =>
    dealAction(out, {
      kind: 'airWave',
      anchor: [0, 1, 0],
      wave: airWaveOf([0, 0, 0, 2, 0, 0], [0, 0, 6], 12, 1, 0.5)!,
    });
  const waves = () => world.getEntitiesWithComponents([AirWaveComponent]);

  beforeEach(async () => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    await world.addSystems(airWaveSystems());
    const scene = world.createEntity('object');
    out = new WorldActionsComponent();
    scene.addComponent(out);
    world.addEntity(scene);
    world.updateRender(dt);
  });

  it('flies the waves thrown while it is added, and takes them with it when removed', () => {
    throwWave();
    world.updateRender(dt);
    expect(waves()).toHaveLength(1);
    world.removeSystems(AIR_WAVE_FLIGHT);
    expect(waves()).toHaveLength(0);
  });

  it('flies none thrown while it was not added', async () => {
    world.removeSystems(AIR_WAVE_FLIGHT);
    throwWave();
    world.updateRender(dt);
    await world.addSystems(airWaveSystems());
    world.updateRender(dt);
    expect(waves()).toHaveLength(0);
    throwWave();
    world.updateRender(dt);
    expect(waves()).toHaveLength(1);
  });
});
