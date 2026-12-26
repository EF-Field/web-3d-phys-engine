import { mat4 } from 'gl-matrix';
import { beforeEach, describe, expect, it } from 'vitest';
import { Mesh3DComponent } from '../../components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { PoseSourceComponent } from '../../components/rendering/PoseSourceComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import { SocketComponent } from '../../components/rendering/SocketComponent';
import { VisibilityParentComponent } from '../../components/rendering/VisibilityParentComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { World } from '../../core/ecs/World';
import { createSocketedModel } from '../socketedModel';

describe('createSocketedModel', () => {
  let world: World;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
  });

  it('adds a hidden model carried on the host node and drawn with the host', () => {
    const local = mat4.fromTranslation(mat4.create(), [0, 1, 0]);
    const entity = createSocketedModel(world, {
      label: 'host/sword',
      assetId: 'sword',
      host: 'host',
      node: 3,
      local,
      visibilityPart: 2,
    });
    expect(world.getEntityById(entity.id)).toBe(entity);
    const socket = entity.getComponent<SocketComponent>(SocketComponent.componentName);
    expect([socket.host, socket.node, [...socket.local]]).toEqual(['host', 3, [...local]]);
    const visibility = entity.getComponent<VisibilityParentComponent>(
      VisibilityParentComponent.componentName,
    );
    expect([visibility.parent, visibility.part]).toEqual(['host', 2]);
    expect(
      entity.getComponent<Mesh3DComponent>(Mesh3DComponent.componentName).descriptor,
    ).toMatchObject({ type: 'gltf', assetId: 'sword' });
    expect(
      entity.getComponent<MeshRenderComponent>(MeshRenderComponent.componentName).visible,
    ).toBe(false);
    expect(entity.tryGetComponent(SkeletonComponent)).toBeUndefined();
  });

  it('gives a skinned model its own skeleton', () => {
    const entity = createSocketedModel(world, {
      label: 'host/horse',
      assetId: 'horse',
      host: 'host',
      node: 0,
      local: mat4.create(),
      skinned: true,
    });
    expect(entity.tryGetComponent(SkeletonComponent)).toBeDefined();
  });

  it('poses a model from its source at the host origin', () => {
    const entity = createSocketedModel(world, {
      label: 'host/outfit',
      assetId: 'outfit',
      host: 'host',
      poseSource: 'host',
    });
    expect([...entity.components.keys()]).toEqual([
      Mesh3DComponent.componentName,
      Transform3DComponent.componentName,
      SkeletonComponent.componentName,
      PoseSourceComponent.componentName,
      SocketComponent.componentName,
      VisibilityParentComponent.componentName,
      MeshRenderComponent.componentName,
    ]);
    expect(entity.getComponent<PoseSourceComponent>(PoseSourceComponent.componentName).source).toBe(
      'host',
    );
    const socket = entity.getComponent<SocketComponent>(SocketComponent.componentName);
    expect([socket.node, [...socket.local]]).toEqual([undefined, [...mat4.create()]]);
  });
});
