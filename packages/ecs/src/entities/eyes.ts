import type { GLTFModel } from '@renderer/assets/GltfModel';
import { instancesOn, restCentreOn } from '@renderer/assets/skinRegion';
import { EyesComponent } from '../components/rendering/EyesComponent';
import type { Entity } from '../core/ecs/Entity';
import type { World } from '../core/ecs/World';

// Of a mesh's skin weight, the share on the head that makes it part of the head. Hair, face,
// hats and ears lie above it; a body mesh that takes in the neck or the horns, below.
const HEAD_SHARE = 0.6;

/**
 * Gives a skinned character's entity its eyes, for a first-person camera, from its model and head
 * joint: the eyes are the middle of the meshes whose name matches `eyeMesh`. Once per entity. A
 * model without the joint or without such meshes gets none, with a warning.
 */
export function attachEyes(
  world: World,
  entity: Entity,
  model: GLTFModel,
  headJoint: string | undefined,
  eyeMesh: RegExp,
): void {
  if (entity.tryGetComponent(EyesComponent)) return;
  const node = model.nodes?.findIndex((candidate) => candidate.name === headJoint) ?? -1;
  const eyes = model.instances.flatMap(({ meshIndex }, index) =>
    eyeMesh.test(model.meshes[meshIndex].name) ? [index] : [],
  );
  const point = node < 0 ? undefined : restCentreOn(model, node, eyes);
  if (!point) {
    console.warn(`${entity.getLabel()}: no eyes found, so no first-person view`);
    return;
  }
  entity.addComponent(
    world.createComponent(EyesComponent, {
      node,
      point,
      head: new Set(instancesOn(model, node, HEAD_SHARE)),
    }),
  );
}
