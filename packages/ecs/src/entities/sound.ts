import type { ReadonlyVec3 } from 'gl-matrix';
import {
  type RequestedSound,
  SoundEmitterComponent,
  type SoundRequest,
} from '../components/audio/SoundEmitterComponent';
import { Transform3DComponent } from '../components/physics/Transform3DComponent';
import type { Entity } from '../core/ecs/Entity';
import type { World } from '../core/ecs/World';

/** Has `entity` sound an event, from wherever it goes. */
export function requestSound(world: World, entity: Entity, request: SoundRequest): RequestedSound {
  let emitter = entity.tryGetComponent(SoundEmitterComponent);
  if (!emitter) {
    emitter = world.createComponent<SoundEmitterComponent, typeof SoundEmitterComponent>(
      SoundEmitterComponent,
      {},
    );
    entity.addComponent(emitter);
  }
  return emitter.request(request);
}

/** Sounds an event at a place, `unit` world units a metre: an entity of its own until it is heard out. */
export function createSoundAt(
  world: World,
  place: ReadonlyVec3,
  unit: number,
  request: SoundRequest,
): Entity {
  const entity = world.createEntity('object');
  entity.setLabel(`sound ${request.event}`);
  entity.addComponent(
    world.createComponent(Transform3DComponent, {
      position: [place[0], place[1], place[2]],
      rotation: [0, 0, 0],
      scale: [unit, unit, unit],
    }),
  );
  const emitter = world.createComponent<SoundEmitterComponent, typeof SoundEmitterComponent>(
    SoundEmitterComponent,
    { once: true },
  );
  emitter.request(request);
  entity.addComponent(emitter);
  world.addEntity(entity);
  return entity;
}
