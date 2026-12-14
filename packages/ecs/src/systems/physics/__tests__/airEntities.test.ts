import { Physics } from '@physics';
import { describe, expect, it } from 'vitest';
import { VortexComponent } from '../../../components/physics/VortexComponent';
import { WaveComponent } from '../../../components/physics/WaveComponent';
import { World } from '../../../core/ecs/World';
import { createVortexEntity } from '../../../entities/areaEffects/vortex';
import { createWaveEntity } from '../../../entities/areaEffects/wave';
import { shedLoop } from '../vortex';
import { VortexSystem } from '../VortexSystem';
import { WaveSystem } from '../WaveSystem';

function worldWith(...systems: (WaveSystem | VortexSystem)[]): World {
  (World as unknown as { instance: World | null }).instance = null;
  const world = new World();
  for (const system of systems) world.addSystem(system);
  return world;
}

describe('the air’s disturbances as entities of their own', () => {
  it('a wave through the air runs out at its front’s speed and is gone once it has run its reach', async () => {
    const world = worldWith(new WaveSystem());
    await world.initSystems();
    const entity = createWaveEntity(world, {
      center: [0, 0, 0],
      medium: 'air',
      energy: 50,
      width: 1,
    })!;
    const wave = entity.getComponent<WaveComponent>(WaveComponent.componentName);
    // Still where its air has slowed to 1 m/s: ½·ρ·u²·2πr·(r/4)·w = E, its pulse 1 m wide
    expect(wave.reach).toBeCloseTo(Math.sqrt(50 / (0.25 * Math.PI * Physics.const.AIR_DENSITY)), 3);
    const seconds = wave.reach / wave.speed;
    let elapsed = 0;
    while (world.getEntitiesWithComponents([WaveComponent]).length > 0 && elapsed < 10) {
      world.updateRender(1 / 60);
      elapsed += 1 / 60;
    }
    expect(elapsed).toBeGreaterThan(seconds - 1 / 30);
    expect(elapsed).toBeLessThan(seconds + 1 / 30);
  });

  it('a vortex ages as it turns and is gone once its air is still', async () => {
    const world = worldWith(new VortexSystem());
    await world.initSystems();
    const entity = createVortexEntity(world, [0, 0, 0]);
    const vortex = entity.getComponent<VortexComponent>(VortexComponent.componentName);
    shedLoop(
      vortex,
      [
        [0, 0, 0],
        [0, 0, 1],
        [1, 0, 1],
        [1, 0, 0],
      ],
      1,
      0.05,
      1e-6,
    );
    world.updateRender(0.5);
    expect(vortex.age[0]).toBeCloseTo(0.5, 9);
    for (let i = 0; i < 200 && world.getEntitiesWithComponents([VortexComponent]).length > 0; i++) {
      world.updateRender(0.5);
    }
    expect(world.getEntitiesWithComponents([VortexComponent])).toHaveLength(0);
  });
});
