import { mat4, type ReadonlyMat4 } from 'gl-matrix';
import type { ClipSocket, SocketPlace } from '../components/rendering/SocketComponent';
import { Mesh3DComponent } from '../components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '../components/physics/Transform3DComponent';
import { PoseSourceComponent } from '../components/rendering/PoseSourceComponent';
import { SkeletonComponent } from '../components/rendering/SkeletonComponent';
import { SocketComponent } from '../components/rendering/SocketComponent';
import { VisibilityParentComponent } from '../components/rendering/VisibilityParentComponent';
import { MeshRenderComponent } from '../components/rendering/render/MeshRenderComponent';
import type { Entity } from '../core/ecs/Entity';
import type { World } from '../core/ecs/World';

export interface SocketedModelProps {
  label: string;
  // A registered glTF asset
  assetId: string;
  // The posed entity carrying it, and the node of its pose it sits on (its model origin when
  // undefined)
  host: string;
  node?: number;
  // Column-major 4x4, relative to `node`; the identity when undefined
  local?: ReadonlyMat4;
  // Other sockets by the host's clip (SocketComponent.byClip)
  byClip?: readonly ClipSocket[];
  // Where it rests while put away (SocketComponent.stow)
  stow?: SocketPlace;
  // The part of the host whose hiding hides it too (VisibilityParentComponent.part)
  visibilityPart?: number;
  // Posed from its own skeleton
  skinned?: boolean;
  // The entity whose skeleton poses it by joint name (PoseSourceComponent): a skinned model
  // that moves as its source does
  poseSource?: string;
}

/**
 * Adds a model carried on a node of a posed host (SocketSystem) and drawn with it, hidden: its
 * caller adds what decides when it shows (a visibility toggle, a skill weapon timeline) and
 * what animates it.
 */
export function createSocketedModel(world: World, props: SocketedModelProps): Entity {
  const entity = world.createEntity('object');
  entity.setLabel(props.label);
  entity.addComponent(
    world.createComponent(Mesh3DComponent, {
      descriptor: { type: 'gltf', primitiveType: 'triangle-list', assetId: props.assetId },
    }),
  );
  entity.addComponent(
    world.createComponent(Transform3DComponent, {
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    }),
  );
  if (props.skinned || props.poseSource !== undefined) {
    entity.addComponent(world.createComponent(SkeletonComponent, {}));
  }
  if (props.poseSource !== undefined) {
    entity.addComponent(world.createComponent(PoseSourceComponent, { source: props.poseSource }));
  }
  entity.addComponent(
    world.createComponent(SocketComponent, {
      host: props.host,
      node: props.node,
      local: props.local ?? mat4.create(),
      byClip: props.byClip,
      stow: props.stow,
    }),
  );
  entity.addComponent(
    world.createComponent(VisibilityParentComponent, {
      parent: props.host,
      part: props.visibilityPart,
    }),
  );
  entity.addComponent(world.createComponent(MeshRenderComponent, { visible: false }));
  world.addEntity(entity);
  return entity;
}
