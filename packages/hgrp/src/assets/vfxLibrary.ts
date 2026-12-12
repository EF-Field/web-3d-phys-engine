import { type ByteSource, readJson } from '@renderer/assets/download';
import type { GLTFModel, GLTFPrimitive } from '@renderer/assets/GltfModel';
import type { EntityVfxFile } from '@renderer/assets/vfx/entityTypes';
import type { EntityRenderVfxAsset, ParticleEffectResources } from '@renderer/assets/vfx/resources';
import type { VfxEffect } from '@renderer/assets/vfx/types';
import {
  createHGRPMaterialFromPreset,
  hgrpUndrawnReason,
  hgrpVariantForShader,
  unityFaceCulling,
  type HGRPMaterialDescriptor,
} from '../render/material/descriptor';
import { hgrpCurvedMaterialAlpha } from '../render/material/override';
import type { HGRPPreset, HGRPPresetMaterial, HGRPPresetRawTexture } from '../formats/preset';
import type { RawTexture } from '@renderer/assets/rawTexture';
import { hgrpParticleVariantForShader } from '../render/material/particle';
import { WebGPUMaterialDescriptor } from '@renderer/material/types';
import { AssetLoader } from '@renderer/webGPU/core/AssetLoader';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';

// The cooked effect library (`<hgrp root>/_vfx/`, hgrp-cook vfx) as the particle
// simulation consumes it. Effects and their presets come in packs (`packs/`,
// hgrp-cook vfx-packs): the pack index names each effect's pack, and a pack is fetched
// once, with every effect in it, the first time one of them is asked for. Then each effect is an effect with everything its renderers draw with resolved — its
// materials built from its preset, their textures and its meshes registered. A material whose
// shader has an HGRP particle path becomes the HGRP material the character stages build from
// the same preset format; any other effect shader goes through a stand-in adapter onto
// `particle_unlit` and is reported as such: what that adapter cannot express is reported, not
// guessed. Everything is loaded once per page and shared by every instance of an effect.
//
// An effect's mesh renderers (MeshRenderer / SkinnedMeshRenderer in the prefab) are drawn as
// regular glTF models on the mesh-entity path: each renderer's mesh with its materials becomes
// a registered model asset that EffectMeshSystem draws on the renderer's node. Their materials
// go through the character material path: a shader the HGRP family implements is that family's
// material, any other shader is reported and its submesh left undrawn. A SkinnedMeshRenderer
// (VfxMeshRenderer.skin) is one skinned instance: its joint palette is EffectMeshSystem's.

/**
 * Where the library's files are published: a path under the library root (`packs/index.json`)
 * to its URL, and every published path, to list the entity render VFX.
 */
export interface VfxLibrarySource {
  // A file of the library by its path under the library root; undefined when not published
  file(path: string): ByteSource | undefined;
  paths(): Iterable<string>;
}

const VFX_PACK_SCHEMA_VERSION = 1;

interface VfxPack {
  schemaVersion: number;
  effects: Record<string, VfxEffect>;
  // By preset file name (VfxEffect.preset)
  presets: Record<string, HGRPPreset>;
}

interface VfxPackIndex {
  schemaVersion: number;
  // Effect name -> pack name (`packs/<pack>.json`)
  packs: Record<string, string>;
}
const ENTITY_EFFECT = /^entity\/([^/]+)\.entity\.json$/;
// Unity BlendMode enum values (UnityEngine.Rendering.BlendMode)
const BLEND_ONE = 1;
const BLEND_SRC_ALPHA = 5;
const BLEND_ONE_MINUS_SRC_ALPHA = 10;

export interface VfxLibrary {
  source: VfxLibrarySource;
  // The pack index, fetched on first use
  index?: Promise<VfxPackIndex>;
  readonly packs: Map<string, Promise<VfxPack>>;
  // Loads by effect name, shared by every caller
  readonly loads: Map<string, Promise<LoadedVfxEffect>>;
  // Every entity render VFX the manifest publishes, by name
  entityEffects: string[];
  readonly entityLoads: Map<string, Promise<LoadedEntityVfx>>;
  // Textures published as their texels, by source id, shared by the materials naming them
  readonly rawTextureLoads: Map<string, Promise<void>>;
}

export interface VfxMaterialReport {
  standInMaterials: string[]; // `<material>: <shader>`, drawn by the particle_unlit stand-in
  unmappedMaterials: string[]; // `<material>: <why>`
  missingTextures: string[]; // referenced by a material, not in the asset manifest
  // Mesh renderers not drawn, or drawn without some submeshes: `<node> <mesh>: skinned, ...`
  // or `<material>: <shader>[, why]`
  undrawnMeshRenderers: string[];
}

export interface LoadedVfxEffect {
  effect: VfxEffect;
  resources: ParticleEffectResources;
  materials: VfxMaterialReport;
}

export interface LoadedEntityVfx {
  asset: EntityRenderVfxAsset;
  materials: VfxMaterialReport;
}

export function createVfxLibrary(source: VfxLibrarySource): VfxLibrary {
  return {
    source,
    packs: new Map(),
    loads: new Map(),
    entityEffects: [...source.paths()]
      .flatMap((path) => ENTITY_EFFECT.exec(path)?.[1] ?? [])
      .sort(),
    entityLoads: new Map(),
    rawTextureLoads: new Map(),
  };
}

function packIndex(library: VfxLibrary): Promise<VfxPackIndex> {
  if (!library.index) {
    const index = readJson<VfxPackIndex>(vfxFile(library, 'packs/index.json')).then((read) => {
      if (read.schemaVersion !== VFX_PACK_SCHEMA_VERSION) {
        throw new Error(
          `[vfx] packs/index.json schema ${read.schemaVersion}, expected ` +
            `${VFX_PACK_SCHEMA_VERSION} (re-run hgrp-cook convert --vfx-only)`,
        );
      }
      return read;
    });
    index.catch(() => (library.index = undefined));
    library.index = index;
  }
  return library.index;
}

function loadPack(library: VfxLibrary, pack: string): Promise<VfxPack> {
  let load = library.packs.get(pack);
  if (!load) {
    load = readJson<VfxPack>(vfxFile(library, `packs/${pack}.json`));
    load.catch(() => library.packs.delete(pack));
    library.packs.set(pack, load);
  }
  return load;
}

/** Every effect the library publishes, by name. */
export async function listVfxEffects(library: VfxLibrary): Promise<string[]> {
  return Object.keys((await packIndex(library)).packs).sort();
}

/** `name` with its resources, loaded on first use. A failed load is retried on the next ask. */
export function loadVfxEffect(library: VfxLibrary, name: string): Promise<LoadedVfxEffect> {
  let load = library.loads.get(name);
  if (!load) {
    load = (async () => {
      const pack = (await packIndex(library)).packs[name];
      if (!pack) throw new Error(`effect ${name} is not in the effect library`);
      const { effects, presets } = await loadPack(library, pack);
      const effect = effects[name];
      const preset = presets[effect.preset];
      const { resources, materials } = await resolveResources(library, effect, preset);
      return { effect, resources, materials };
    })();
    load.catch(() => library.loads.delete(name));
    library.loads.set(name, load);
  }
  return load;
}

/**
 * The entity render VFX `name` (hgrp-cook vfx-entity), ready to register on an
 * EntityRenderVfxComponent: an additive effect's overlay material built from its preset on the
 * character material path (a shader the HGRP family does not implement is reported and the
 * effect draws no overlay), a dissolve effect's texture resolved to its texture id. Loaded on first
 * use; a failed load is retried on the next ask.
 */
export function loadEntityVfx(library: VfxLibrary, name: string): Promise<LoadedEntityVfx> {
  let load = library.entityLoads.get(name);
  if (!load) {
    load = (async () => {
      const { effect } = await readJson<EntityVfxFile>(
        vfxFile(library, `entity/${name}.entity.json`),
      );
      const materials: VfxMaterialReport = {
        standInMaterials: [],
        unmappedMaterials: [],
        missingTextures: [],
        undrawnMeshRenderers: [],
      };
      const asset: EntityRenderVfxAsset = { effect };
      if (effect.kind === 'additive' || effect.kind === 'afterImage') {
        const preset = await readJson<HGRPPreset>(vfxFile(library, `entity/${effect.preset}`));
        const material = await presetMaterial(
          library,
          preset,
          effect.material,
          materials,
          materials.unmappedMaterials,
        );
        if (material && effect.kind === 'additive') {
          asset.overlay = { materialKey: material.materialKey, material };
        } else if (effect.kind === 'afterImage') {
          if (material) {
            asset.capture = { materialKey: material.materialKey, material };
          }
          if (effect.depthOnlyMaterial) {
            const depthOnly = await presetMaterial(
              library,
              preset,
              effect.depthOnlyMaterial,
              materials,
              materials.unmappedMaterials,
            );
            if (depthOnly) {
              asset.captureDepthOnly = { materialKey: depthOnly.materialKey, material: depthOnly };
            }
          }
          if (effect.materialOutline) {
            const outline = await presetMaterial(
              library,
              preset,
              effect.materialOutline,
              materials,
              materials.unmappedMaterials,
            );
            if (outline) {
              asset.captureOutline = { materialKey: outline.materialKey, material: outline };
            }
          }
        }
      } else if (effect.kind === 'dissolve' && effect.dissolveTexture) {
        const texture = library.source.file(`textures/${effect.dissolveTexture}`);
        if (texture) {
          await AssetLoader.loadTexture(texture);
          asset.dissolveTexture = texture.id;
        } else {
          materials.missingTextures.push(effect.dissolveTexture);
        }
      }
      return { asset, materials };
    })();
    load.catch(() => library.entityLoads.delete(name));
    library.entityLoads.set(name, load);
  }
  return load;
}

function vfxFile(library: VfxLibrary, path: string): ByteSource {
  const file = library.source.file(path);
  if (!file) throw new Error(`[vfx] ${path} is not published`);
  return file;
}

async function resolveResources(
  library: VfxLibrary,
  effect: VfxEffect,
  preset: HGRPPreset,
): Promise<{ resources: ParticleEffectResources; materials: VfxMaterialReport }> {
  const used = new Set<string>();
  const screenMaterials = new Set<string>();
  const meshes = new Set<string>();
  const shapeMeshes = new Set<string>();
  const shapeTextures = new Set<string>();
  for (const system of effect.systems) {
    if (system.renderer.material) used.add(system.renderer.material);
    for (const name of system.renderer.submeshMaterials ?? []) if (name) used.add(name);
    if (system.trails && system.renderer.trailMaterial) used.add(system.renderer.trailMaterial);
    if (system.renderer.mode === 'mesh') {
      if (system.renderer.mesh) meshes.add(system.renderer.mesh);
      for (const entry of system.renderer.meshes ?? []) {
        if (entry.mesh) meshes.add(entry.mesh);
      }
    }
    if (system.shape?.type === 'mesh' && system.shape.mesh) shapeMeshes.add(system.shape.mesh);
    if (system.shape?.texture) shapeTextures.add(system.shape.texture);
  }
  for (const trail of effect.trailRenderers ?? []) {
    if (trail.material) used.add(trail.material);
  }
  for (const line of effect.lineRenderers ?? []) {
    if (line.material) used.add(line.material);
  }
  const playEntityVfx = new Set<string>();
  for (const asset of effect.playVfxAssets ?? []) {
    for (const name of asset.entityVfx) {
      if (name) playEntityVfx.add(name);
    }
  }
  const extraTextures = new Set<string>();
  for (const se of effect.screenEffects ?? []) {
    if (se.kind === 'screenMaterial' && se.material) {
      used.add(se.material);
      screenMaterials.add(se.material);
    }
    if (se.kind === 'bwFlash') {
      if (se.useFlashTex && se.flashTexture) extraTextures.add(se.flashTexture);
      if (se.useMaskTex && se.maskTexture) extraTextures.add(se.maskTexture);
    }
  }

  const resources: ParticleEffectResources = {
    materials: {},
    fadeAlpha: hgrpCurvedMaterialAlpha,
    meshes: {},
    shapeMeshes: {},
  };
  const report: VfxMaterialReport = {
    standInMaterials: [],
    unmappedMaterials: [],
    missingTextures: [],
    undrawnMeshRenderers: [],
  };
  if (extraTextures.size > 0) {
    resources.textures = {};
    await Promise.all(
      [...extraTextures].map(async (file) => {
        const texture = library.source.file(`textures/${file}`);
        if (!texture) {
          report.missingTextures.push(file);
          return;
        }
        await AssetLoader.loadTexture(texture);
        resources.textures![file] = texture.id;
      }),
    );
  }
  await Promise.all(
    [...used].map(async (name) => {
      const source = preset.materials[name];
      if (!source) {
        report.unmappedMaterials.push(`${name}: not in the preset`);
        return;
      }
      const textures = await loadMaterialTextures(library, source, report);
      const isHgrp =
        Boolean(hgrpParticleVariantForShader(source.shader)) ||
        (screenMaterials.has(name) && Boolean(hgrpVariantForShader(source.shader)));
      if (isHgrp) {
        const material = createHGRPMaterialFromPreset(
          preset.character,
          name,
          { ...source, textures },
          (file) => vfxTextureId(library, file),
        );
        resources.materials[name] = { material, materialKey: material.materialKey };
        return;
      }
      const standIn = vfxStandInMaterial(library, source, textures);
      if ('why' in standIn) {
        report.unmappedMaterials.push(`${name}: ${source.shader}, ${standIn.why}`);
        return;
      }
      resources.materials[name] = {
        material: standIn,
        materialKey: `vfx_standin:${effect.preset}:${name}`,
      };
      report.standInMaterials.push(`${name}: ${source.shader}`);
    }),
  );
  await Promise.all(
    [...meshes].map(async (file) => {
      const primitives = (await loadVfxMesh(library, file)).meshes[0]?.primitives ?? [];
      resources.meshes![file] = primitives.map(({ geometry }, submesh) => ({
        geometryId: submesh === 0 ? vfxMeshAssetId(file) : `${vfxMeshAssetId(file)}#${submesh}`,
        geometry,
      }));
    }),
  );
  await Promise.all(
    [...shapeMeshes].map(async (file) => {
      const geometry = (await loadVfxMesh(library, file)).meshes[0]?.primitives[0]?.geometry;
      if (!geometry) return;
      const count = geometry.vertexCount;
      const stride = count > 0 ? geometry.vertices.length / count : 0;
      const positions = new Float32Array(count * 3);
      const hasNormals = stride >= 6;
      const hasColors = stride >= 14;
      const normals = hasNormals ? new Float32Array(count * 3) : undefined;
      const colors = hasColors ? new Float32Array(count * 4) : undefined;
      for (let i = 0; i < count; i++) {
        const base = i * stride;
        positions.set(geometry.vertices.subarray(base, base + 3), i * 3);
        if (normals) normals.set(geometry.vertices.subarray(base + 3, base + 6), i * 3);
        if (colors) colors.set(geometry.vertices.subarray(base + 10, base + 14), i * 4);
      }
      resources.shapeMeshes![file] = {
        positions,
        ...(normals ? { normals } : {}),
        ...(colors ? { colors } : {}),
        indices: geometry.indices,
      };
    }),
  );
  if (shapeTextures.size > 0) {
    resources.shapeTextures = {};
    await Promise.all(
      [...shapeTextures].map(async (file) => {
        const texture = library.source.file(`textures/${file}`);
        if (!texture) {
          report.missingTextures.push(file);
          return;
        }
        await AssetLoader.loadTexture(texture);
        const decoded = decodeShapeTexture(texture.id);
        if (decoded) resources.shapeTextures![file] = decoded;
      }),
    );
  }
  resources.meshRenderers = await resolveMeshRenderers(library, effect, preset, report);
  if (playEntityVfx.size > 0) {
    // Pre-load VFXPlayVFXAsset entity render VFX dependencies published in the library so their
    // materials and textures are ready when ParticleSimulationSystem triggers playback.
    await Promise.all(
      [...playEntityVfx].map((name) =>
        library.source.file(`entity/${name}.entity.json`)
          ? loadEntityVfx(library, name).catch(() => undefined)
          : Promise.resolve(undefined),
      ),
    );
  }
  report.standInMaterials.sort();
  report.unmappedMaterials.sort();
  report.missingTextures = [...new Set(report.missingTextures)].sort();
  report.undrawnMeshRenderers = [...new Set(report.undrawnMeshRenderers)].sort();
  return { resources, materials: report };
}

/**
 * Registers each mesh renderer that has something to draw as a glTF model of its own — the
 * renderer's mesh, one primitive per submesh, with the material the renderer assigns it — and
 * lists them for EffectMeshSystem. A submesh whose material cannot be drawn is left out, and a
 * skinned renderer altogether.
 */
async function resolveMeshRenderers(
  library: VfxLibrary,
  effect: VfxEffect,
  preset: HGRPPreset,
  report: VfxMaterialReport,
): Promise<{ renderer: number; assetId: string }[]> {
  const materials = new Map<string, Promise<HGRPMaterialDescriptor | undefined>>();
  const materialOf = (name: string) => {
    let material = materials.get(name);
    if (!material) {
      material = presetMaterial(library, preset, name, report, report.undrawnMeshRenderers);
      materials.set(name, material);
    }
    return material;
  };

  const drawn = await Promise.all(
    effect.meshRenderers.map(async (def, renderer) => {
      const model = await loadVfxMesh(library, def.mesh);
      const [mesh] = model.meshes;
      const [instance] = model.instances;
      if (!mesh || !instance) return undefined;
      const primitives: GLTFPrimitive[] = [];
      for (const [submesh, primitive] of mesh.primitives.entries()) {
        const name = def.materials[submesh];
        const material = name ? await materialOf(name) : undefined;
        if (material) primitives.push({ geometry: primitive.geometry, material });
      }
      if (primitives.length === 0) return undefined;
      const assetId = `vfx_renderer:${effect.name}:${renderer}`;
      if (!assetRegistry.getAssetDescriptor(assetId)) {
        const rendererModel: GLTFModel = {
          meshes: [{ name: mesh.name, primitives }],
          instances: [
            {
              meshIndex: 0,
              worldMatrix: instance.worldMatrix,
              node: instance.node,
              ...(def.skin ? { skinIndex: 0 } : {}),
            },
          ],
        };
        assetRegistry.register<'gltf'>(assetId, rendererModel, {
          type: 'gltf',
          dependencies: [vfxMeshAssetId(def.mesh)],
          lifecycle: 'persistent',
        });
      }
      return { renderer, assetId };
    }),
  );
  return drawn.filter((entry) => entry !== undefined);
}

/**
 * The material a mesh renderer (or an entity VFX overlay) draws `name` with, through the
 * character material path, or undefined (reported in `undrawn`) when its shader has no
 * implementation here.
 */
async function presetMaterial(
  library: VfxLibrary,
  preset: HGRPPreset,
  name: string,
  report: VfxMaterialReport,
  undrawn: string[],
): Promise<HGRPMaterialDescriptor | undefined> {
  const exported = preset.materials[name];
  if (!exported) {
    undrawn.push(`${name}: not in the preset`);
    return undefined;
  }
  const reason = hgrpUndrawnReason(exported.shader);
  if (reason) {
    undrawn.push(`${name}: ${exported.shader}, ${reason}`);
    return undefined;
  }

  if (!hgrpVariantForShader(exported.shader)) {
    undrawn.push(`${name}: ${exported.shader}`);
    return undefined;
  }
  const textures = await loadMaterialTextures(library, exported, report);
  return createHGRPMaterialFromPreset(preset.character, name, { ...exported, textures }, (file) =>
    vfxTextureId(library, file),
  );
}

// Every effect's textures sit in a few folders, many shared between effects: each is one asset,
// registered under its source's id. `path` is the texture's in the library (`textures/<file>`).
function vfxTextureId(library: VfxLibrary, path: string): string {
  return vfxFile(library, path).id;
}

/**
 * Registers a material's textures (vfxTextureId) and returns its texture table, each slot's
 * texture by its path in the library, without the files the manifest does not publish. Those are
 * reported: a dropped slot turns its subsystem off rather than sampling a silent white.
 */
async function loadMaterialTextures(
  library: VfxLibrary,
  source: HGRPPresetMaterial,
  report: VfxMaterialReport,
): Promise<Record<string, string>> {
  const textures: Record<string, string> = {};
  await Promise.all([
    ...Object.entries(source.textures).map(async ([slot, file]) => {
      const path = `textures/${file}`;
      const texture = library.source.file(path);
      if (!texture) {
        report.missingTextures.push(file);
        return;
      }
      await AssetLoader.loadTexture(texture);
      textures[slot] = path;
    }),
    ...Object.entries(source.rawTextures ?? {}).map(async ([slot, raw]) => {
      const texture = library.source.file(raw.file);
      if (!texture) {
        report.missingTextures.push(raw.file);
        return;
      }
      await loadRawTexture(library, texture, raw);
      textures[slot] = raw.file;
    }),
  ]);
  return textures;
}

// RGBA half floats, 8 bytes a texel, its rows top down
const RAW_TEXEL_BYTES = 8;

function loadRawTexture(
  library: VfxLibrary,
  source: ByteSource,
  raw: HGRPPresetRawTexture,
): Promise<void> {
  let load = library.rawTextureLoads.get(source.id);
  if (!load) {
    load = registerRawTexture(source, raw);
    library.rawTextureLoads.set(source.id, load);
  }
  return load;
}

async function registerRawTexture(source: ByteSource, raw: HGRPPresetRawTexture): Promise<void> {
  if (assetRegistry.getAssetDescriptor(source.id)) return;
  const data = await source.read();
  if (data.byteLength !== raw.width * raw.height * RAW_TEXEL_BYTES) {
    throw new Error(`[vfx] ${raw.file} is not ${raw.width}×${raw.height} RGBA16F`);
  }
  const texture: RawTexture = {
    kind: 'raw',
    format: 'rgba16float',
    width: raw.width,
    height: raw.height,
    bytesPerTexel: RAW_TEXEL_BYTES,
    data,
  };
  assetRegistry.register(source.id, texture, {
    type: 'texture',
    dependencies: [],
    memorySize: data.byteLength,
  });
}

/**
 * Stand-in for an effect shader without a particle path: one texture times a tint on
 * `particle_unlit`. Main texture = `_MainTex`, else the first `_SampleTex*`, white when there is
 * none; tint = `_TintColor` x `_TintColorIntensity`. particle_unlit writes premultiplied color,
 * so Unity's One / OneMinusSrcAlpha and SrcAlpha / OneMinusSrcAlpha both land on the
 * premultiplied blend, and a One destination on it with alpha 0 (additive). Other blend pairs
 * are reported unmapped.
 */
function vfxStandInMaterial(
  library: VfxLibrary,
  source: HGRPPresetMaterial,
  textures: Record<string, string>,
): WebGPUMaterialDescriptor | { why: string } {
  const src = source.floats._SrcBlend;
  const dst = source.floats._DstBlend;
  let additive: number;
  if ((src === BLEND_ONE || src === BLEND_SRC_ALPHA) && dst === BLEND_ONE_MINUS_SRC_ALPHA) {
    additive = 0;
  } else if ((src === BLEND_ONE || src === BLEND_SRC_ALPHA) && dst === BLEND_ONE) {
    additive = 1;
  } else {
    return { why: `blend ${src}/${dst}` };
  }

  const sample = Object.keys(textures)
    .filter((slot) => /^_SampleTex\d+$/.test(slot))
    .sort()[0];
  const textureFile = textures._MainTex ?? (sample ? textures[sample] : undefined);
  const [r = 1, g = 1, b = 1, a = 1] = source.colors._TintColor ?? [];
  return {
    materialType: 'normal',
    customShaderId: 'particle_unlit_shader',
    albedo: { r, g, b, a },
    metallic: 0,
    roughness: 1,
    emissive: { r: 0, g: 0, b: 0, a: 1 },
    emissiveIntensity: 0,
    albedoTextureId: textureFile ? vfxTextureId(library, textureFile) : undefined,
    alphaMode: 'blend',
    blendMode: 'premultiplied',
    cullMode: unityFaceCulling(source.floats._CullMode),
    shaderParams: {
      intensity: source.floats._TintColorIntensity ?? 1,
      additive,
      frameBlending: 0,
    },
  };
}

// Reads RGBA texels from a loaded ImageBitmap onto CPU memory so ShapeModule texture emission
// can clip and tint particles; KTX2 block textures and headless environments without 2D canvas
// support return undefined rather than throwing.
function decodeShapeTexture(
  assetId: string,
): { width: number; height: number; data: Uint8ClampedArray } | undefined {
  const raw = assetRegistry.getAssetDescriptor(assetId)?.rawData as
    | { width?: number; height?: number; mipLevels?: unknown }
    | undefined;
  if (!raw || raw.mipLevels || typeof raw.width !== 'number' || typeof raw.height !== 'number') {
    return undefined;
  }
  const width = raw.width;
  const height = raw.height;
  if (width <= 0 || height <= 0) return undefined;
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.drawImage(raw as unknown as CanvasImageSource, 0, 0);
    return { width, height, data: ctx.getImageData(0, 0, width, height).data };
  }
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.drawImage(raw as unknown as CanvasImageSource, 0, 0);
    return { width, height, data: ctx.getImageData(0, 0, width, height).data };
  }
  return undefined;
}

// Meshes are registered assets, global to the page: loaded once whichever effect asks first,
// and kept (persistent) since this cache hands them out again after their last user goes
const loadedMeshes = new Map<string, Promise<GLTFModel>>();

function vfxMeshAssetId(file: string): string {
  return `vfx_mesh:${file}`;
}

function loadVfxMesh(library: VfxLibrary, file: string): Promise<GLTFModel> {
  let loading = loadedMeshes.get(file);
  if (!loading) {
    const assetId = vfxMeshAssetId(file);
    loading = AssetLoader.loadGLB(vfxFile(library, file), assetId).then(() => {
      assetRegistry.persist(assetId);
      const model = assetRegistry.getAssetDescriptor<'gltf'>(assetId)?.rawData as
        | GLTFModel
        | undefined;
      if (!model) throw new Error(`${file}: no model registered`);
      return model;
    });
    loading.catch(() => loadedMeshes.delete(file));
    loadedMeshes.set(file, loading);
  }
  return loading;
}
