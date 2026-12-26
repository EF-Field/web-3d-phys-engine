import {
  geometryShards,
  gltfShardParts,
  type ShardPart,
  shardMeshes,
} from '@renderer/assets/shardMeshes';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import type { ShardCut } from '@renderer/geometry/shards/types';
import { GeometryFactory } from '@renderer/geometry/GeometryFactory';
import { AssetLoader } from '@renderer/webGPU/core/AssetLoader';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import {
  BreakableComponent,
  type BreakableProps,
  type BreakPattern,
  breakPattern,
} from '../components/physics/BreakableComponent';
import { Mesh3DComponent } from '../components/physics/mesh/Mesh3DComponent';
import { SystemPriorities } from '../constants/systemPriorities';
import type { Entity } from '../core/ecs/Entity';
import type { World } from '../core/ecs/World';
import { ShatterSystem } from '../systems/physics/ShatterSystem';

/** How a body breaks (BreakableProps), whatever it is. */
export interface BreakOptions extends Omit<BreakableProps, 'pattern' | 'mass'> {
  // Metres: the edge of a cube as large as a shard is on the mean; and the most shards there are, a
  // body too large for them breaking into larger ones
  size: number;
  most: number;
}

export interface BreakableBody {
  // kg; or what it is made of, kg/m³
  mass: number | { density: number };
  // Metres a unit of its mesh is (1 if not given)
  scale?: number;
  // Of a glTF model, what of it breaks and in which colours, asked once a model: all the
  // document's own materials draw when not given. What is left out goes with the body
  parts?: () => readonly ShardPart[] | Promise<readonly ShardPart[]>;
  // Of any other mesh, the linear colour it shows, white if not given: what its material's shader
  // draws cannot be read off it
  color?: readonly [number, number, number];
}

type Patterns = Map<string, Promise<BreakPattern>>;

// A custom mesh is known by its vertices alone, and its patterns go with them; the others' are the
// world's (ShatterSystem.patterns)
const custom = new WeakMap<object, Patterns>();

/**
 * Lets `entity` break into boxes filling the outline of its mesh (BreakableComponent) — a loaded
 * glTF model, one of the engine's shapes or a mesh of its own — under whatever lands a blow past
 * its threshold on it. The mesh is cut once for each size of shard, off the main thread, as
 * it is now: one given other vertices since (Mesh3DComponent.setMesh) has to be made breakable
 * anew. An open surface, with no inside, breaks as a sheet.
 */
export async function makeBreakable(
  world: World,
  entity: Entity,
  { mass, scale = 1, parts, color = [1, 1, 1] }: BreakableBody,
  { size, most, ...breaks }: BreakOptions,
): Promise<void> {
  const mesh = entity.tryGetComponent(Mesh3DComponent);
  if (!mesh || mesh.descriptor.type === 'unset') {
    throw new Error(`[makeBreakable] ${entity.getLabel() || entity.id} has no mesh`);
  }
  const { descriptor } = mesh;
  const cut: ShardCut = { size: size / scale, most };
  const fineness = `${cut.size}:${most}`;
  const shatter = world.getSystem<ShatterSystem>(
    ShatterSystem.systemName,
    SystemPriorities.SHATTER,
  );
  if (!shatter) throw new Error('[makeBreakable] the world has no ShatterSystem to break it');
  let patterns = shatter.patterns;
  let key: string;
  if (descriptor.type === 'gltf') {
    key = `${descriptor.assetId}:${fineness}`;
  } else if (descriptor.type === 'mesh') {
    const { vertices } = descriptor;
    patterns = custom.get(vertices) ?? new Map();
    custom.set(vertices, patterns);
    key = `${color}:${fineness}`;
  } else {
    key = `${descriptor.type}:${JSON.stringify(descriptor.params)}:${color}:${fineness}`;
  }
  let made = patterns.get(key);
  if (!made) {
    made =
      descriptor.type === 'gltf'
        ? cutModel(descriptor.assetId, cut, parts)
        : cutMesh(mesh, cut, color);
    patterns.set(key, made);
    made.catch(() => patterns.delete(key));
  }
  const pattern = await made;
  entity.addComponent(
    world.createComponent(BreakableComponent, {
      ...breaks,
      pattern,
      mass: typeof mass === 'number' ? mass : mass.density * scale ** 3 * volumeOf(pattern),
    }),
  );
}

const volumeOf = ({ shards }: BreakPattern) =>
  shards.volumes.reduce((sum, volume) => sum + volume, 0);

async function cutModel(
  assetId: string,
  cut: ShardCut,
  parts: BreakableBody['parts'],
): Promise<BreakPattern> {
  const model = assetRegistry.getAssetDescriptor<'gltf'>(assetId)?.rawData as GLTFModel | undefined;
  if (!model) throw new Error(`[makeBreakable] ${assetId} is not loaded`);
  const of = parts ? await parts() : gltfShardParts(model);
  return breakPattern(model, await AssetLoader.cutShards(shardMeshes(model, of), cut));
}

async function cutMesh(
  mesh: Mesh3DComponent,
  cut: ShardCut,
  color: readonly [number, number, number],
): Promise<BreakPattern> {
  const geometry =
    mesh.geometryData ??
    GeometryFactory.createGeometryDataByDescriptor(mesh.descriptor, mesh.getPrimitiveType());
  return breakPattern(undefined, await AssetLoader.cutShards(geometryShards(geometry, color), cut));
}
