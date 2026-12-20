import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { attachEyes } from '@ecs/entities/eyes';
import type { GLTFModel } from '@renderer/assets/GltfModel';

// Every character's eyes have a mesh of their own, named by the part (S_actor_<name>_iris_01)
const IRIS = /_iris_/i;

/** Gives a character's entity its eyes, for a first-person camera, from its model and head joint. */
export function attachHGRPEyes(
  world: World,
  entity: Entity,
  model: GLTFModel,
  headJoint: string | undefined,
): void {
  attachEyes(world, entity, model, headJoint, IRIS);
}
