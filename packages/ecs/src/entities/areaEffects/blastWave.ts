import { BlastWaveComponent } from '../../components/physics/BlastWaveComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import type { Entity } from '../../core/ecs/Entity';
import type { World } from '../../core/ecs/World';

// m/s: how fast a blast's front runs out along the ground, and the air speed its wave ends at
const BLAST_FRONT = 12;
const BLAST_STILL = 1;

/**
 * The wave a blast at `center` (world units) sets running, an entity of its own: a blast
 * `radius` m wide setting its air moving at `speed` m/s. Its air falls as its width over the
 * distance its front has run, so it is still once it has run its width times its speed over
 * BLAST_STILL (BlastWaveSystem removes it then).
 */
export function createBlastWaveEntity(
  world: World,
  center: ArrayLike<number>,
  radius: number,
  speed: number,
): Entity {
  if (!(radius > 0) || !(speed > 0)) {
    throw new Error(`blast wave: none (${radius} m wide, ${speed} m/s)`);
  }
  const reach = (radius * speed) / BLAST_STILL;
  const entity = world.createEntity('areaEffect');
  entity.setLabel('blastWave');
  entity.addComponent(
    world.createComponent(Transform3DComponent, {
      position: [center[0], center[1], center[2]],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    }),
  );
  entity.addComponent(
    world.createComponent(BlastWaveComponent, { radius, peak: speed, speed: BLAST_FRONT, reach }),
  );
  world.addEntity(entity);
  return entity;
}
