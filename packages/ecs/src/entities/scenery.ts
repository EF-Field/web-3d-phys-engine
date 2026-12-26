import { mat4, vec3, type ReadonlyMat4 } from 'gl-matrix';
import { type BoxBounds, growByTransformedBox } from '@renderer/geometry/bounds';
import { gltfGeometryId, type GLTFMaterial, type GLTFModel } from '@renderer/assets/GltfModel';
import { buildInstanceCullSet } from '@renderer/frame/instanceCull';
import type {
  InstanceBatch,
  InstanceEmission,
  InstanceIrradiance,
  InstanceSurroundings,
} from '@renderer/frame/types';
import type { GeometryData } from '@renderer/geometry/GeometryFactory';
import type { Vec3 } from '@renderer/types/base';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import { ColliderComponent } from '../components/physics/ColliderComponent';
import { InstanceRenderComponent } from '../components/rendering/InstanceRenderComponent';
import { BackdropTag } from '../components/rendering/BackdropTag';
import type { Entity } from '../core/ecs/Entity';
import type { World } from '../core/ecs/World';
import { sceneryMeshCollider } from './sceneryCollider';

export interface SceneryProps {
  label: string;
  // A registered glTF asset
  assetId: string;
  // Where each copy of the model's root sits in the world (column-major): every node of the
  // model is instanced once per placement, so a repeated piece (a ground tile, a rock) stays one
  // draw per primitive however many copies there are
  placements: readonly ReadonlyMat4[];
  // InstanceBatch.cameraClearance of every batch but the ground's: the set never hides what the
  // camera frames, and never cuts away what the figure stands on
  cameraClearance?: InstanceBatch['cameraClearance'];
  // What of the model is ground: surfaces figures stand and walk on
  ground?: SceneryGround;
  // SceneryPiecesProps.collisionTolerance
  collisionTolerance?: number;
}

// The ground of a scenery model: all of it, or the listed primitives of its meshes
export type SceneryGround = 'all' | readonly { mesh: number; primitive: number }[];

export function isSceneryGround(
  ground: SceneryGround | undefined,
  mesh: number,
  primitive: number,
): boolean {
  if (ground === 'all') return true;
  return ground?.some((entry) => entry.mesh === mesh && entry.primitive === primitive) ?? false;
}

/**
 * Adds a static glTF model — a room, a building, a set — as instance batches: one batch per
 * primitive of each mesh, one instance per node that references the mesh and placement.
 * Instance batches are shaded by the scene lighting (key light, environment IBL and probe), the
 * same lighting the characters stand in, and a mesh the document reuses across nodes is one draw.
 *
 * Skinned meshes and primitives whose material belongs to a material family are left out: a
 * scenery model is static PBR.
 */
export function createScenery(world: World, props: SceneryProps): Entity {
  const model = assetRegistry.getAssetData(props.assetId) as GLTFModel | undefined;
  if (!model) throw new Error(`[scenery] ${props.assetId} is not a registered glTF model`);
  return createSceneryPieces(world, {
    label: props.label,
    pieces: modelPieces(model, props),
    assets: [props.assetId],
    cameraClearance: props.cameraClearance,
    collisionTolerance: props.collisionTolerance,
  });
}

// One primitive drawn with one material at many places: a batch of a scenery entity
export interface SceneryPiece {
  // Unique among the entity's pieces
  key: string;
  // Owner of the geometry and material (InstanceBatch.assetId); none for generated geometry
  assetId?: string;
  geometryId: string;
  geometryData: GeometryData;
  material: GLTFMaterial;
  // World matrices (column-major), one per instance
  matrices: readonly ReadonlyMat4[];
  // A surface figures stand and walk on: never cleared from the camera's view
  ground?: boolean;
  // Glow from the material's emissive map (InstanceBatch.emission), its red channel in `red`
  emission?: { batch: InstanceEmission; red?: [number, number, number] };
  // The room the piece stands in, lighting it in place of the scene (InstanceBatch.surroundings)
  surroundings?: InstanceSurroundings;
  // The indirect light baked over the set the piece belongs to (InstanceBatch.irradiance)
  irradiance?: InstanceIrradiance;
}

export interface SceneryPiecesProps {
  label: string;
  pieces: readonly SceneryPiece[];
  // The registered assets the pieces draw from, held while the entity lives
  assets: string[];
  // InstanceBatch.cameraClearance of every piece but the ground's
  cameraClearance?: InstanceBatch['cameraClearance'];
  // How far, in world units, the collision surface may stray from the drawn pieces; without it
  // the drawn triangles collide as they are
  collisionTolerance?: number;
  // Whether bodies meet the pieces; on unless turned off, as for a set only looked at
  solid?: boolean;
}

/** Adds static pieces as one entity's instance batches (see createScenery). */
export function createSceneryPieces(world: World, props: SceneryPiecesProps): Entity {
  const entity = world.createEntity('object');
  entity.setLabel(props.label);
  // Every piece's instances in one set the GPU culls per instance: a large scene costs what is in
  // view, not what it holds
  const set = buildInstanceCullSet(
    `${entity.id}:instances`,
    entity.numericId,
    props.pieces.map((piece) => ({
      bounds: piece.geometryData.bounds,
      matrices: piece.matrices,
      emission: piece.emission?.red,
    })),
  );
  const batches: InstanceBatch[] = props.pieces.map((piece, draw) => ({
    batchKey: `${entity.id}:${piece.key}`,
    bounds: instancedBounds(piece.geometryData.bounds, piece.matrices),
    entityId: entity.numericId,
    assetId: piece.assetId,
    geometryId: piece.geometryId,
    geometryData: piece.geometryData,
    materialKey: piece.material.materialKey,
    material: piece.material,
    cameraClearance: piece.ground ? undefined : props.cameraClearance,
    emission: piece.emission?.batch,
    surroundings: piece.surroundings,
    irradiance: piece.irradiance,
    records: { kind: 'culled', set, draw },
  }));
  entity.addComponent(
    world.createComponent(InstanceRenderComponent, { batches, assets: props.assets }),
  );
  const collider =
    props.solid === false ? undefined : sceneryMeshCollider(props.pieces, props.collisionTolerance);
  if (collider)
    entity.addComponent(world.createComponent(ColliderComponent, { shape3D: collider }));
  entity.addComponent(world.createComponent(BackdropTag, {}));
  world.addEntity(entity);
  return entity;
}

function modelPieces(
  model: GLTFModel,
  { assetId, placements, ground }: SceneryProps,
): SceneryPiece[] {
  const placed = new Map<number, mat4[]>();
  for (const instance of model.instances) {
    if (instance.skinIndex !== undefined) continue;
    let list = placed.get(instance.meshIndex);
    if (!list) placed.set(instance.meshIndex, (list = []));
    for (const placement of placements) {
      list.push(mat4.multiply(mat4.create(), placement, instance.worldMatrix));
    }
  }

  const pieces: SceneryPiece[] = [];
  for (const [meshIndex, matrices] of placed) {
    model.meshes[meshIndex].primitives.forEach((primitive, primitiveIndex) => {
      if (primitive.material.materialType !== 'gltf') return;
      pieces.push({
        key: `m${meshIndex}p${primitiveIndex}`,
        assetId,
        geometryId: gltfGeometryId(assetId, meshIndex, primitiveIndex),
        geometryData: primitive.geometry,
        material: primitive.material as GLTFMaterial,
        matrices,
        ground: isSceneryGround(ground, meshIndex, primitiveIndex),
      });
    });
  }
  return pieces;
}

// The world-space box around a primitive's local box under every instance matrix
function instancedBounds(
  local: BoxBounds,
  matrices: readonly ReadonlyMat4[],
): { min: Vec3; max: Vec3 } {
  const min = vec3.fromValues(Infinity, Infinity, Infinity);
  const max = vec3.fromValues(-Infinity, -Infinity, -Infinity);
  for (const m of matrices) growByTransformedBox(min, max, m, local);
  return { min, max };
}
