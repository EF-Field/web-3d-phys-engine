import { EyesComponent } from '@ecs/components/rendering/EyesComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { instancesOn, restCentreOn } from '@renderer/assets/skinRegion';

// Of a mesh's skin weight, the share on the head that makes it part of the head. Hair, face,
// hats and ears lie above it; a body mesh that takes in the neck or the horns, below.
const HEAD_SHARE = 0.6;
// Every character's eyes have a mesh of their own, named by the part (S_actor_<name>_iris_01)
const IRIS = /_iris_/i;

/**
 * Gives a character's entity its eyes, for a first-person camera, from its model and head joint.
 * Once per entity. A model without the joint or without irises gets none, with a warning.
 */
export function attachHGRPEyes(
  world: World,
  entity: Entity,
  model: GLTFModel,
  headJoint: string | undefined,
): void {
  if (entity.tryGetComponent(EyesComponent)) return;
  const node = model.nodes?.findIndex((candidate) => candidate.name === headJoint) ?? -1;
  const irises = model.instances.flatMap(({ meshIndex }, index) =>
    IRIS.test(model.meshes[meshIndex].name) ? [index] : [],
  );
  const point = node < 0 ? undefined : restCentreOn(model, node, irises);
  if (!point) {
    console.warn(`[hgrp] ${entity.getLabel()}: no eyes found, so no first-person view`);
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
