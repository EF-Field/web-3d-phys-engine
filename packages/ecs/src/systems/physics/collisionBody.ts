import type RAPIER from '@dimforge/rapier3d-simd-compat';
import type { Collider3DShape } from '../../components/physics/ColliderComponent';
import type { Entity } from '../../core/ecs/Entity';
import type { quat, vec3 } from 'gl-matrix';
import type { Vec3 } from '../../types/types';
import type { StaticShape } from './props/protocol';

/**
 * A ColliderComponent's collider in the collision world (CollisionWorldSystem): the world builds
 * it, the component holds it, and detaching the component (its entity removed, or the component
 * taken off) releases it from the world.
 */
export interface CollisionBody {
  // Unique among the world's bodies, for the props' mirror of the static ones
  id: number;
  entity: Entity;
  // The shape the collider was built from
  shape: Collider3DShape;
  collider: RAPIER.Collider;
  // A tube's colliders, one a segment (the first is `collider`), and each one's pose in the
  // entity's frame: its middle, the turn that lays a capsule's y axis along it and half its length
  parts?: { collider: RAPIER.Collider; middle: vec3; turn: quat; half: number }[];
  // What a static body is to the props' mirror, and whether the mirror has it
  mirror?: StaticShape;
  mirrored: boolean;
  controller?: RAPIER.KinematicCharacterController;
  // Where a capsule's center was last moved to: where its pusher in the props' world goes
  center: Vec3 | undefined;
  // The transform the collider was last placed at (static shapes)
  placed: Float32Array;
  // Takes the collider out of its world
  release(): void;
}
