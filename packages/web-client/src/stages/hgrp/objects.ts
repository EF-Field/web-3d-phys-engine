import { ColliderComponent } from '@ecs/components/physics/ColliderComponent';
import { Mesh3DComponent } from '@ecs/components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { MaterialComponent } from '@ecs/components/rendering/render/MaterialComponent';
import { MeshRenderComponent } from '@ecs/components/rendering/render/MeshRenderComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { type BreakOptions, makeBreakable } from '@ecs/entities/breakable';
import { preloadEntities } from '@ecs/systems/rendering/preload';
import type { Vec3 } from '@ecs/types/types';
import { rgba } from '@ecs/utils/color';
import { STATE_COLOR_SHADER_ID } from '@reaction/render/library';
import { modelBounds } from '@renderer/assets/modelBounds';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { GeometryFactory } from '@renderer/geometry/GeometryFactory';
import type { AnyMesh3DShapeDescriptor } from '@renderer/geometry/types';
import { AssetLoader } from '@renderer/webGPU/core/AssetLoader';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import type { Text } from '../../ui/i18n/text';

// Plain things to break, which stand where they are put: the engine's own shapes, and an imported
// glTF model that is one

// kg/m³, a light wood's
const DENSITY = 500;

/** A thing to break: an engine shape in one linear colour, or a glTF file. */
export interface HGRPObject {
  id: string;
  name: Text;
  source:
    | { shape: AnyMesh3DShapeDescriptor; color: readonly [number, number, number] }
    | { file: string };
}

export const HGRP_OBJECTS: readonly HGRPObject[] = [
  {
    id: 'object:cube',
    name: { en: 'Cube (engine shape)', zh: '正方体（引擎几何体）' },
    source: {
      shape: { type: 'cube', params: { sx: 1, sy: 1, sz: 1 } },
      color: [0.75, 0.18, 0.08],
    },
  },
  {
    id: 'object:sphere',
    name: { en: 'Sphere (engine shape)', zh: '球（引擎几何体）' },
    source: {
      shape: { type: 'sphere', params: { radius: 0.6, nx: 32, ny: 16 } },
      color: [0.08, 0.3, 0.75],
    },
  },
  {
    id: 'object:torus',
    name: { en: 'Torus (engine shape)', zh: '圆环（引擎几何体）' },
    source: {
      shape: { type: 'torus', params: { radius: 0.7, minorRadius: 0.2 } },
      color: [0.75, 0.5, 0.06],
    },
  },
  {
    id: 'object:gltfBox',
    name: { en: 'Textured box (imported glTF)', zh: '贴图方块（导入的 glTF）' },
    source: { file: 'BoxTextured/glTF-Binary/BoxTextured.glb' },
  },
];

/**
 * Puts `object` on the ground at `at`, hidden, solid and breaking as `breaks` has it, in a world
 * of `unit` units a metre.
 */
export async function createHGRPObject(
  world: World,
  { id, source }: HGRPObject,
  at: Vec3,
  breaks: BreakOptions,
  unit: number,
): Promise<Entity> {
  const entity = world.createEntity('object');
  entity.setLabel(id);
  const { min, max } = await addMesh(world, entity, id, source);
  entity.addComponent(
    world.createComponent(Transform3DComponent, {
      position: [at[0], at[1] - min[1] * unit, at[2]],
      rotation: [0, 0, 0],
      scale: [unit, unit, unit],
    }),
  );
  const axes = [0, 1, 2] as const;
  entity.addComponent(
    world.createComponent(ColliderComponent, {
      shape3D: {
        kind: 'box',
        center: axes.map((k) => ((min[k] + max[k]) / 2) * unit) as Vec3,
        halfExtents: axes.map((k) => ((max[k] - min[k]) / 2) * unit) as Vec3,
      },
    }),
  );
  entity.addComponent(world.createComponent(MeshRenderComponent, { visible: false }));
  world.addEntity(entity);
  try {
    await Promise.all([
      makeBreakable(
        world,
        entity,
        { mass: { density: DENSITY }, color: 'color' in source ? source.color : undefined },
        breaks,
      ),
      preloadEntities([entity]),
    ]);
  } catch (error) {
    world.removeEntity(entity);
    throw error;
  }
  return entity;
}

// Its mesh and what draws it; its bounds, metres
async function addMesh(
  world: World,
  entity: Entity,
  id: string,
  source: HGRPObject['source'],
): Promise<{ min: ArrayLike<number>; max: ArrayLike<number> }> {
  if ('file' in source) {
    if (!assetRegistry.getAssetDescriptor(id)) {
      await AssetLoader.loadGLTFModelFromURL(
        `${import.meta.env.VITE_GLTF_SAMPLES_BASE}/${source.file}`,
        id,
      );
    }
    entity.addComponent(
      world.createComponent(Mesh3DComponent, {
        descriptor: { type: 'gltf', primitiveType: 'triangle-list', assetId: id },
      }),
    );
    return modelBounds(assetRegistry.getAssetDescriptor<'gltf'>(id)!.rawData as GLTFModel);
  }
  const { shape, color } = source;
  entity.addComponent(world.createComponent(Mesh3DComponent, { descriptor: shape }));
  entity.addComponent(
    world.createComponent(MaterialComponent, {
      material: {
        albedo: rgba('#ffffff'),
        metallic: 0,
        roughness: 1,
        emissive: rgba('#000000'),
        emissiveIntensity: 0,
        materialType: 'normal',
        customShaderId: STATE_COLOR_SHADER_ID,
        uniformBufferId: id,
        shaderParams: { color },
      },
    }),
  );
  return GeometryFactory.createGeometryDataByDescriptor(shape).bounds;
}
