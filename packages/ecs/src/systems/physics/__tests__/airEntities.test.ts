import { describe, expect, it } from 'vitest';
import { BlastWaveComponent } from '../../../components/physics/BlastWaveComponent';
import { VortexComponent } from '../../../components/physics/VortexComponent';
import { World } from '../../../core/ecs/World';
import { createBlastWaveEntity } from '../../../entities/areaEffects/blastWave';
import { createVortexEntity } from '../../../entities/areaEffects/vortex';
import { BlastWaveSystem } from '../BlastWaveSystem';
import { shedLoop } from '../vortex';
import { VortexSystem } from '../VortexSystem';

function worldWith(...systems: (BlastWaveSystem | VortexSystem)[]): World {
  (World as unknown as { instance: World | null }).instance = null;
  const world = new World();
  for (const system of systems) world.addSystem(system);
  return world;
}

describe('the air’s disturbances as entities of their own', () => {
  it('a blast wave runs out at its front’s speed and is gone once its front has passed its reach', async () => {
    const world = worldWith(new BlastWaveSystem());
    await world.initSystems();
    const entity = createBlastWaveEntity(world, [0, 0, 0], 2, 3);
    const wave = entity.getComponent<BlastWaveComponent>(BlastWaveComponent.componentName);
    // Still once it has run its width times its speed over 1 m/s, its front's back past that
    expect(wave.reach).toBeCloseTo(6, 9);
    const seconds = (wave.reach + wave.radius) / wave.speed;
    let elapsed = 0;
    while (world.getEntitiesWithComponents([BlastWaveComponent]).length > 0 && elapsed < 10) {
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
