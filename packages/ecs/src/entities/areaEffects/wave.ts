import { Physics } from '@physics';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { WaveComponent, type WaveMedium } from '../../components/physics/WaveComponent';
import type { Entity } from '../../core/ecs/Entity';
import type { World } from '../../core/ecs/World';

// Each medium: how fast a wave's front runs through it, m/s; what it runs through; and the speed
// its medium moves at in it that moves nothing visibly any more, m/s.
// The ground: loose dry soil and litter, a surface wave's speed through it (a Rayleigh wave's,
// the low end); a pulse as wide as an impact on it lasts (a few ms), damped over a few metres;
// still at a 5 mm hop.
// The air: a blast's gust front, far slower than its sound; its air flowing out along the ground
// in a layer a quarter as deep as it has run, its pulse as wide as the blast, so that as it sets
// off its ring holds the air of the blast's disc (impactBlast: as wide, half as high); still at a
// breeze
const MEDIA: Record<
  WaveMedium,
  { speed: number; law: (width?: number) => Physics.Wave.Law; still: number }
> = {
  ground: {
    speed: 40,
    law: () => ({ density: 1500, width: 0.25, attenuation: 10 }),
    still: 0.3,
  },
  air: {
    speed: 12,
    law: (width = 1) => ({
      density: Physics.const.AIR_DENSITY,
      width,
      attenuation: Infinity,
      deepens: 0.25,
    }),
    still: 1,
  },
};

export interface WaveSource {
  // World units: where it sets off, on the ground
  center: ArrayLike<number>;
  medium: WaveMedium;
  // J
  energy: number;
  // m: how wide its pulse is, where the medium's own does not set it (an air wave's: its blast)
  width?: number;
}

/**
 * The wave `source` sets running, an entity of its own; none for one too weak to move its
 * medium visibly. WaveSystem runs it on and removes it once it has run its reach.
 */
export function createWaveEntity(world: World, source: WaveSource): Entity | undefined {
  const medium = MEDIA[source.medium];
  const law = medium.law(source.width);
  const reach = Physics.Wave.reach(source.energy, medium.still, law);
  if (!(reach > 0)) return undefined;
  const { center } = source;
  const entity = world.createEntity('areaEffect');
  entity.setLabel(`${source.medium}Wave`);
  entity.addComponent(
    world.createComponent(Transform3DComponent, {
      position: [center[0], center[1], center[2]],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    }),
  );
  entity.addComponent(
    world.createComponent(WaveComponent, {
      medium: source.medium,
      energy: source.energy,
      speed: medium.speed,
      law,
      reach,
    }),
  );
  world.addEntity(entity);
  return entity;
}
