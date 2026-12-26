import { mat4, type ReadonlyMat4, vec3 } from 'gl-matrix';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { LightFamilyDataComponent } from '@ecs/components/rendering/LightFamilyDataComponent';
import { LightSource3DComponent } from '@ecs/components/rendering/LightSource3DComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import type { SceneryPiece } from '@ecs/entities/scenery';
import { type DownloadProgress, DownloadTally } from '@renderer/assets/download';
import { gltfGeometryId, type GLTFMaterial, type GLTFModel } from '@renderer/assets/GltfModel';
import {
  type InstanceIrradiance,
  type InstanceSurroundings,
  LightType,
} from '@renderer/frame/types';
import { AssetLoader } from '@renderer/webGPU/core/AssetLoader';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import type { HGRPAssetSet } from '../assets/assetSet';
import { AuthoredLightComponent } from './AuthoredLightComponent';
import {
  HGRP_SCENE_SCHEMA_VERSION,
  type HGRPScene,
  type HGRPSceneIndex,
  type HGRPSceneIrradiance,
  type HGRPSceneLight,
  type HGRPSceneMaterial,
  type HGRPSceneReflection,
} from '../formats/scene';

const ROOT = '_scenes/';
const RERUN = 'hgrp-cook convert --scenes-only';
const ROW_FLOATS = 12;
// RGBA half floats
const HALF4_BYTES = 8;

/**
 * The scenes an asset set publishes: those its scene index lists and it holds, a deployment keeping
 * some back.
 */
export async function readHGRPSceneList(set: HGRPAssetSet): Promise<HGRPSceneIndex['scenes']> {
  if (!set.file(`${ROOT}index.json`)) return [];
  const index = await set.json<HGRPSceneIndex>(
    `${ROOT}index.json`,
    HGRP_SCENE_SCHEMA_VERSION,
    RERUN,
  );
  return index.scenes.filter(({ file }) => set.file(`${ROOT}${file}`));
}

export interface HGRPLoadedScene {
  readonly scene: HGRPScene;
  /** The state it was loaded in, of a scene that has several. */
  readonly variant?: string;
  /** Every registered asset the pieces draw from: hold them while the pieces are drawn. */
  readonly assets: string[];
  /** One piece per batch, its instances placed by the scene's `placement` (scene metres → world). */
  readonly pieces: SceneryPiece[];
  /** A room's own lights in this state, placed as the pieces are. */
  readonly lights: readonly HGRPSceneLight[];
}

export interface HGRPScenePlacement {
  /** Scene metres → world. */
  placement: (scene: HGRPScene) => ReadonlyMat4;
  /** The state of a scene that has several (`HGRPScene.variants`); absent, its first. */
  variant?: string;
  onProgress?: (progress: HGRPSceneProgress) => void;
}

export interface HGRPSceneProgress {
  /** How many of its meshes and textures are ready to draw, of how many. */
  done: number;
  total: number;
  /** Bytes fetched for them, of how many: where the set does not say, of the sizes known so far. */
  loadedBytes: number;
  totalBytes: number;
}

/**
 * A published scene, loaded and ready to draw: its meshes and textures registered (shared with
 * any other scene that uses them), each batch a scenery piece shaded as glTF PBR (base color,
 * normal, ORM, alpha test or blend, double-sided). A room's pieces are lit by its own lights
 * (addHGRPSceneLights) and what its reflection probe saw, in place of the stage's.
 */
export async function loadHGRPScene(
  set: HGRPAssetSet,
  file: string,
  { placement, variant: asked, onProgress }: HGRPScenePlacement,
): Promise<HGRPLoadedScene> {
  const scene = await set.json<HGRPScene>(`${ROOT}${file}`, HGRP_SCENE_SCHEMA_VERSION, RERUN);
  const variant = asked ?? scene.variants?.[0];
  if (variant !== undefined && !scene.variants?.includes(variant)) {
    throw new Error(`[hgrp] scene ${scene.id} has no state ${variant}`);
  }
  const shown = ({ variants }: { variants?: string[] }) => !variants || variants.includes(variant!);
  const toWorld = placement(scene);
  const source = (path: string) => {
    const found = set.file(`${ROOT}${path}`);
    if (!found) throw new Error(`[hgrp] the asset set does not publish ${ROOT}${path}`);
    return found;
  };
  const assets = new Set<string>();
  const textures = scene.materials.flatMap((material) => Object.values(material.textures));
  // By the asset id each is registered under
  const parts = new Map([
    ...scene.meshes.map((mesh) => [`scene:${mesh.file}`, mesh.file] as const),
    ...textures.map((name) => [`scene:${name}`, `textures/${name}`] as const),
  ]);
  const toFetch = [...parts].filter(([assetId]) => !assetRegistry.getAssetDescriptor(assetId));
  const published = set.downloadBytes(toFetch.map(([, path]) => ROOT + path));
  let done = 0;
  const report = ({ loaded, total }: DownloadProgress) =>
    onProgress?.({
      done,
      total: parts.size,
      loadedBytes: loaded,
      totalBytes: published ?? total,
    });
  const tally = new DownloadTally(report);
  const ready = () => {
    done++;
    report(tally.progress());
  };
  report(tally.progress());

  const textureIds = new Map<string, Promise<string>>();
  const texture = (path: string | undefined): Promise<string | undefined> => {
    if (path === undefined) return Promise.resolve(undefined);
    let id = textureIds.get(path);
    if (!id) {
      const assetId = `scene:${path}`;
      id = AssetLoader.loadTexture(source(`textures/${path}`), assetId, 'normal', () =>
        tally.track(),
      ).then(() => {
        ready();
        return assetId;
      });
      textureIds.set(path, id);
    }
    return id.then((assetId) => (assets.add(assetId), assetId));
  };

  const [rows, models, materials, surroundings, irradiance] = await Promise.all([
    source(scene.instances)
      .read()
      // A copy: the bytes may sit in a pack at an offset Float32Array cannot view
      .then((bytes) => new Float32Array(bytes.slice().buffer)),
    Promise.all(
      scene.meshes.map(async ({ file: meshFile }) => {
        const assetId = `scene:${meshFile}`;
        if (!assetRegistry.getAssetDescriptor(assetId)) {
          await AssetLoader.loadGLB(source(meshFile), assetId, tally.track());
        }
        assets.add(assetId);
        ready();
        return { assetId, model: assetRegistry.getAssetData(assetId) as GLTFModel };
      }),
    ),
    Promise.all(
      scene.materials.map((material, index) =>
        sceneMaterial(material, `scene:${scene.id}:${index}`, texture),
      ),
    ),
    scene.reflection &&
      loadReflection(scene.reflection, source).then((reflection) => {
        assets.add(reflection);
        return surroundingsOf(scene.reflection!, reflection, toWorld);
      }),
    scene.irradiance &&
      loadIrradiance(scene.irradiance, source).then((volume) => {
        assets.add(volume);
        return irradianceOf(scene.irradiance!, volume, toWorld);
      }),
  ]);

  const pieces = scene.batches.filter(shown).map((batch, index): SceneryPiece => {
    const { assetId, model } = models[batch.mesh];
    const primitive = model.meshes[0]?.primitives[batch.submesh];
    if (!primitive) {
      throw new Error(`[hgrp] scene ${scene.id}: ${assetId} has no submesh ${batch.submesh}`);
    }
    const matrices: mat4[] = [];
    for (let i = batch.first; i < batch.first + batch.count; i++) {
      const r = rows.subarray(i * ROW_FLOATS, (i + 1) * ROW_FLOATS);
      // prettier-ignore
      const local = mat4.fromValues(
        r[0], r[4], r[8], 0,
        r[1], r[5], r[9], 0,
        r[2], r[6], r[10], 0,
        r[3], r[7], r[11], 1,
      );
      matrices.push(mat4.multiply(local, toWorld, local));
    }
    return {
      key: `b${index}`,
      assetId,
      geometryId: gltfGeometryId(assetId, 0, batch.submesh),
      geometryData: primitive.geometry,
      material: materials[batch.material],
      matrices,
      ground: batch.ground,
      emission: emissionOf(scene.materials[batch.material]),
      surroundings,
      irradiance,
    };
  });
  const lights = (scene.lights ?? []).filter(shown).map((light): HGRPSceneLight => ({
    ...light,
    position: [...vec3.transformMat4(vec3.create(), light.position, toWorld)] as Vec3,
    direction: [...directionTo(light.direction, toWorld)] as Vec3,
  }));
  return { scene, variant, assets: [...assets], pieces, lights };
}

type Vec3 = [number, number, number];

function directionTo(direction: Vec3, toWorld: ReadonlyMat4): vec3 {
  const origin = mat4.getTranslation(vec3.create(), toWorld);
  const out = vec3.transformMat4(vec3.create(), direction, toWorld);
  return vec3.normalize(out, vec3.subtract(out, out, origin));
}

/**
 * Adds a loaded room's lights to the world, one entity each. They light the scenery and, as the
 * rig of each does its own, the characters standing among them.
 */
export function addHGRPSceneLights(
  world: World,
  { lights }: Pick<HGRPLoadedScene, 'lights'>,
  label: string,
): Entity[] {
  return lights.map((light) => {
    const entity = world.createEntity('object');
    entity.setLabel(label);
    entity.addComponent(
      world.createComponent(Transform3DComponent, {
        position: light.position,
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
      }),
    );
    entity.addComponent(
      world.createComponent(LightSource3DComponent, {
        type: light.kind === 'spot' ? LightType.SPOT : LightType.POINT,
        color: light.color,
        intensity: light.intensity,
        range: light.range,
        direction: light.direction,
        innerConeAngle: light.innerCone,
        outerConeAngle: light.outerCone,
        lightsScenery: !light.charactersOnly,
      }),
    );
    entity.addComponent(
      world.createComponent(LightFamilyDataComponent, {
        data: {
          shading: {
            type: light.npr.type,
            params: light.npr.params,
            falloffExponent: light.falloffExponent,
            specularIntensity: light.specular,
          },
        },
      }),
    );
    entity.addComponent(
      world.createComponent(AuthoredLightComponent, { intensity: light.intensity }),
    );
    world.addEntity(entity);
    return entity;
  });
}

async function loadReflection(
  { file, size, mips }: HGRPSceneReflection,
  source: (path: string) => { read(): Promise<Uint8Array> },
): Promise<string> {
  const assetId = `scene:${file}`;
  if (!assetRegistry.getAssetDescriptor(assetId)) {
    assetRegistry.register<'texture'>(
      assetId,
      {
        kind: 'raw',
        format: 'rgba16float',
        width: size,
        height: size,
        bytesPerTexel: HALF4_BYTES,
        cube: true,
        levels: mips,
        data: await source(file).read(),
      },
      { type: 'texture', dependencies: [] },
    );
  }
  return assetId;
}

async function loadIrradiance(
  { file, size: [width, height, depth] }: HGRPSceneIrradiance,
  source: (path: string) => { read(): Promise<Uint8Array> },
): Promise<string> {
  const assetId = `scene:${file}`;
  if (!assetRegistry.getAssetDescriptor(assetId)) {
    assetRegistry.register<'texture'>(
      assetId,
      {
        kind: 'raw',
        format: 'rgba16float',
        width,
        height,
        bytesPerTexel: HALF4_BYTES,
        depth: 3 * depth,
        data: await source(file).read(),
      },
      { type: 'texture', dependencies: [] },
    );
  }
  return assetId;
}

function irradianceOf(
  { size, origin, spacing, reference }: HGRPSceneIrradiance,
  texture: string,
  toWorld: ReadonlyMat4,
): InstanceIrradiance {
  const cellsToWorld = mat4.translate(mat4.create(), toWorld, origin);
  mat4.scale(cellsToWorld, cellsToWorld, [spacing, spacing, spacing]);
  return {
    texture,
    size,
    toCells: mat4.invert(mat4.create(), cellsToWorld)!,
    reference,
  };
}

function surroundingsOf(
  { center, halfExtents, boxProjection, intensity, irradiance }: HGRPSceneReflection,
  reflection: string,
  toWorld: ReadonlyMat4,
): InstanceSurroundings {
  const at = (sign: number) =>
    vec3.transformMat4(
      vec3.create(),
      vec3.scaleAndAdd(vec3.create(), center, halfExtents, sign),
      toWorld,
    );
  return {
    reflection,
    center: [...vec3.transformMat4(vec3.create(), center, toWorld)] as Vec3,
    box: boxProjection ? { min: [...at(-1)] as Vec3, max: [...at(1)] as Vec3 } : undefined,
    intensity,
    irradiance: irradianceRows(irradiance),
  };
}

/** Nine coefficients a channel (HGRPSceneReflection.irradiance) as InstanceSurroundings' rows. */
export function irradianceRows(sh: readonly number[]): Float32Array {
  const rows = new Float32Array(28);
  for (let channel = 0; channel < 3; channel++) {
    const [c, y, z, x, xy, yz, zz, xz, xxyy] = sh.slice(channel * 9, channel * 9 + 9);
    rows.set([x, y, z, c - zz], channel * 4);
    rows.set([xy, yz, 3 * zz, xz], 12 + channel * 4);
    rows[24 + channel] = xxyy;
  }
  return rows;
}

function emissionOf({ emission }: HGRPSceneMaterial): SceneryPiece['emission'] {
  if (!emission) return undefined;
  return {
    batch: {
      uvSet: emission.uvSet,
      green: emission.green,
      blue: emission.blue,
      falloff: emission.falloff,
      albedo: emission.albedo,
      ignoreExposure: false,
    },
    red: emission.red,
  };
}

/**
 * A scene's material as the renderer draws it; `texture` loads a file of it and gives the id it is
 * registered under.
 */
export async function sceneMaterial(
  material: HGRPSceneMaterial,
  materialKey: string,
  texture: (path: string | undefined) => Promise<string | undefined>,
): Promise<GLTFMaterial> {
  const [baseColor, normal, orm, emission] = await Promise.all([
    texture(material.textures.baseColor),
    texture(material.textures.normal),
    texture(material.textures.orm),
    texture(material.textures.emission),
  ]);
  return {
    materialType: 'gltf',
    materialKey,
    baseColorFactor: material.baseColor,
    baseColorTexture: baseColor,
    baseColorUv: material.baseColorUv,
    surfaceUv: material.surfaceUv,
    metallicFactor: material.metallic,
    roughnessFactor: material.roughness,
    metallicRoughnessTexture: orm,
    occlusionTexture: orm,
    occlusionStrength: material.occlusionStrength,
    normalTexture: normal,
    normalScale: material.normalScale,
    // The emission map glows through the batch's emission, not the plain emissive term
    emissiveTexture: emission,
    emissiveFactor: [0, 0, 0],
    alphaMode: material.alpha,
    // The shader tests alpha whenever the cutoff is above zero
    alphaCutoff: material.alpha === 'mask' ? material.alphaCutoff : 0,
    doubleSided: material.doubleSided,
  };
}
