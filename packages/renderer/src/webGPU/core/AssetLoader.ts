import type { AnimationClip } from '@animation/clip/types';
import type { ClipSkeleton } from '@animation/retarget/branch';
import {
  type ByteReport,
  type ByteSource,
  type DownloadProgress,
  DownloadTally,
  fetchBytes,
  urlByteSource,
} from '../../assets/download';
import { imageDataOf } from '../../assets/image/decode';
import { compressedTextureBytes, type CompressedTextureTarget } from '../../assets/ktx2/types';
import { isKTX2 } from '../../assets/ktx2/file';
import type { GLTFDocumentEdits } from '../../assets/gltfEdits';
import { modelNodePaths } from '../../assets/gltfAnimations';
import type { ParsedGLTFMaterial, ParsedGLTFModel } from '../../assets/gltfParse';
import type { ShardSource } from '../../assets/shardMeshes';
import { AssetWorkers } from '../../assets/worker/pool';
import { ownedBuffer } from '../../assets/worker/transfer';
import {
  GLTFMaterial,
  GLTFMesh,
  GLTFModel,
  GLTF_DEFAULT_MATERIAL,
  GLTFPrimitiveMaterial,
  GLTF_TEXTURE_SLOTS,
  gltfModelTextureIds,
} from '../../assets/GltfModel';
import type { ShardCut, ShardPattern } from '../../geometry/shards/types';
import {
  AssetDescriptor,
  AssetMetadata,
  assetRegistry,
  AssetType,
  RawDataType,
} from './AssetRegistry';

/**
 * Asset Loader - Centralized asset loading for the game engine
 * Only responsible for file loading and CPU data storage
 * Does NOT create GPU resources - that's handled by GPUResourceCoordinator
 */
export interface AssetLoadProgress extends DownloadProgress {
  // 'processing': every byte is in; the model is being parsed and its materials built
  phase: 'download' | 'processing';
}

// A binary glTF whose materials a material family builds from data of its own, joined onto the
// document's materials (MaterialFamily presets by material name).
export interface FamilyModelLoad {
  model: ByteSource;
  assetId: string;
  // Every texture the materials sample, each registered under its source's id
  textures: readonly ByteSource[];
  // Builds a document material once the textures are registered
  resolveMaterial: GLTFMaterialResolver;
  // Completes the model's materials from the assembled model (its skins), before it registers
  finish?: (model: GLTFModel) => void;
  // Posed by clips attached afterwards (loadGLTFClips): the node hierarchy is kept even when
  // the model has no skin or animation of its own, a rigid prop whose nodes its clips move
  posed?: boolean;
  // A variant of the model, applied to its document before it is registered
  edits?: GLTFDocumentEdits;
  priority?: 'low' | 'normal' | 'high';
  onProgress?: (progress: AssetLoadProgress) => void;
}

// Builds a document material into a renderable one: a material family that joins external data
// onto glb materials (HGRP presets by material name) replaces the default PBR conversion here
// instead of maintaining a second glTF ingestion path.
export type GLTFMaterialResolver = (
  material: ParsedGLTFMaterial,
  materialIndex: number,
) => Promise<GLTFPrimitiveMaterial>;

export interface ClipSource {
  name: string;
  source: ByteSource;
  // The model's own clip: its channels on missing nodes are worth a warning
  own?: boolean;
  // Carried onto the attached clip (AnimationClip.tags)
  tags?: readonly string[];
  // Fits a clip baked on another model to this one, given the skeleton it was baked on, before
  // anything can play it
  fit?: (clip: AnimationClip, source: ClipSkeleton) => void | Promise<void>;
}

export class AssetLoader {
  /**
   * Initialize the asset loader
   * No longer needs GPU resource managers as dependencies
   */
  static initialize(): void {
    console.log('[AssetLoader] Initialized - CPU-only asset loading');
  }

  /**
   * Load texture from URL (for bundled assets)
   * @param url URL to the texture file
   * @param assetId Unique identifier for the asset
   * @param priority Loading priority
   * @param track Byte report for the download
   * @returns Promise that resolves when texture is loaded
   *
   * An id already registered, or being loaded, is not loaded again: callers that share a
   * texture (one file referenced by several materials, under the one id its URL gives it) all
   * wait on the same load. `track` is asked for a byte report only by the call that downloads
   * the file.
   */
  static loadTextureFromURL(
    url: string,
    assetId: string,
    priority: 'low' | 'normal' | 'high' = 'normal',
    track?: () => ByteReport,
  ): Promise<void> {
    return this.loadTexture(urlByteSource(url), assetId, priority, track);
  }

  /** loadTextureFromURL for bytes from any source; the id defaults to the source's. */
  static loadTexture(
    source: ByteSource,
    assetId = source.id,
    priority: 'low' | 'normal' | 'high' = 'normal',
    track?: () => ByteReport,
  ): Promise<void> {
    if (assetRegistry.reuse(assetId)) return Promise.resolve();
    let load = this.textureLoads.get(assetId);
    if (!load) {
      load = this.fetchTexture(source, assetId, track?.()).finally(() =>
        this.textureLoads.delete(assetId),
      );
      this.textureLoads.set(assetId, load);
    }
    return load;
  }

  private static readonly textureLoads = new Map<string, Promise<void>>();

  /**
   * The block format KTX2 textures are transcoded to: set by the renderer from its device's
   * features (assets/ktx2 compressedTextureTarget). WebGPU guarantees every adapter one of
   * BC and ASTC, so null means a device created without requesting them.
   */
  static compressedTextureTarget: CompressedTextureTarget | null = null;

  private static async loadCompressedTexture(bytes: Uint8Array, assetId: string): Promise<void> {
    const target = this.compressedTextureTarget;
    if (!target) {
      throw new Error(`${assetId} is KTX2, but the device has neither BC nor ASTC enabled`);
    }
    const texture = await this.assetWorkers().run('ktx2', { bytes: ownedBuffer(bytes), target });
    assetRegistry.register(assetId, texture, {
      type: 'texture',
      dependencies: [],
      memorySize: compressedTextureBytes(texture),
    });
  }

  private static async fetchTexture(
    source: ByteSource,
    assetId: string,
    report?: ByteReport,
  ): Promise<void> {
    try {
      console.log(`[AssetLoader] Loading texture: ${source.id}`);

      // The registry holds exactly one decoded-image type — ImageData — so every GPU-texture
      // creation site can rely on it (HTMLImageElement registrations silently fell through
      // MaterialBinder's image check and rendered as the default white texture).
      const bytes = await source.read(report);
      if (isKTX2(bytes)) {
        await this.loadCompressedTexture(bytes, assetId);
      } else {
        await this.loadImageTexture(bytes, assetId);
      }

      console.log(`[AssetLoader] Successfully loaded texture: ${assetId}`);
    } catch (error) {
      console.error(`[AssetLoader] Failed to load texture ${assetId}:`, error);
      throw error;
    }
  }

  /**
   * Load texture from File object (for user file selection)
   * @param file Texture file object
   * @param assetId Unique identifier for the asset
   * @param priority Loading priority
   * @returns Promise that resolves when texture is loaded
   */
  static async loadTextureFromFile(
    file: File,
    assetId: string,
    priority: 'low' | 'normal' | 'high' = 'normal',
  ): Promise<void> {
    try {
      console.log(`[AssetLoader] Loading texture from file: ${file.name}`);

      // Decoded through the same registration path as URLs
      await this.loadImageTexture(new Uint8Array(await file.arrayBuffer()), assetId);

      console.log(`[AssetLoader] Successfully loaded texture: ${assetId}`);
    } catch (error) {
      console.error(`[AssetLoader] Failed to load texture ${assetId}:`, error);
      throw error;
    }
  }

  /**
   * Load multiple assets in parallel
   * @param assets Array of asset loading tasks
   * @returns Promise that resolves when all assets are loaded
   */
  static async loadAssets(assets: AssetLoadingTask[]): Promise<void> {
    console.log(`[AssetLoader] Loading ${assets.length} assets in parallel`);

    const loadPromises = assets.map(async (asset) => {
      try {
        switch (asset.type) {
          case 'texture_url':
            await this.loadTextureFromURL(asset.url, asset.assetId, asset.priority);
            break;
          case 'texture_file':
            await this.loadTextureFromFile(asset.file, asset.assetId, asset.priority);
            break;
          case 'gltf_model_url': {
            const a = asset as unknown as {
              url: string;
              assetId: string;
              priority?: 'low' | 'normal' | 'high';
            };
            await this.loadGLTFModelFromURL(a.url, a.assetId, a.priority);
            break;
          }
          default:
            throw new Error(`Unknown asset type: ${(asset as AssetLoadingTask).type}`);
        }
      } catch (error) {
        console.error(`[AssetLoader] Failed to load asset ${asset.assetId}:`, error);
        throw error;
      }
    });

    await Promise.all(loadPromises);
    console.log(`[AssetLoader] Successfully loaded all ${assets.length} assets`);
  }

  /**
   * Load GLTF/GLB model from URL and parse into CPU-side GeometryData arrays.
   * This does not create any GPU resources; it only registers CPU data.
   */
  static async loadGLTFModelFromURL(
    url: string,
    assetId: string,
    priority: 'low' | 'normal' | 'high' = 'normal',
    // Optional per-document material conversion hook: material families that join external
    // data onto glb materials (HGRP presets by material name) replace the default PBR
    // extraction here instead of maintaining a second glTF ingestion path.
    materialResolver?: GLTFMaterialResolver,
  ): Promise<void> {
    console.log(`[AssetLoader] Loading GLTF model from URL: ${url}`);
    let parsed: ParsedGLTFModel;
    try {
      // A .gltf references its buffers and images by URIs relative to the document, which
      // the worker resolves against its absolute URL; a binary glTF is self-contained, read
      // as bytes whatever its URL's extension (WebIO would pick the format by it).
      parsed = await this.assetWorkers().run('gltf', {
        source: /\.gltf(?:[?#]|$)/i.test(url)
          ? { url: new URL(url, location.href).href }
          : { bytes: ownedBuffer(await fetchBytes(url)) },
      });
    } catch (error) {
      console.error(`[AssetLoader] Failed to load GLTF model ${assetId}:`, error);
      throw error;
    }
    await this.registerGLTFModel(parsed, assetId, materialResolver);
  }

  /** A binary glTF from any byte source, registered like loadGLTFModelFromURL's. */
  static async loadGLB(source: ByteSource, assetId: string, report?: ByteReport): Promise<void> {
    const bytes = ownedBuffer(await source.read(report));
    await this.registerGLTFModel(
      await this.assetWorkers().run('gltf', { source: { bytes } }),
      assetId,
    );
  }

  /**
   * The boxes a body breaks into (geometry/shards), worked out off the main thread: they
   * fill its meshes in their base colours.
   */
  static async cutShards({ meshes, textures }: ShardSource, cut: ShardCut): Promise<ShardPattern> {
    const sent = await Promise.all(
      textures.map(async (texture) =>
        'texels' in texture
          ? // A copy: what goes to a worker is gone from here, and these are still drawn with
            { ...texture.texels, data: texture.texels.data.slice() }
          : ownedBuffer(await texture.read()),
      ),
    );
    return this.assetWorkers().run('shards', { meshes, textures: sent, cut });
  }

  private static workers: AssetWorkers | undefined;

  /**
   * The workers assets are decoded on (glTF, clips, KTX2, images): the app's worker pool, handed in at
   * boot and taken back (undefined) when the pool is disposed.
   */
  static useWorkers(workers: AssetWorkers | undefined): void {
    this.workers = workers;
  }

  private static assetWorkers(): AssetWorkers {
    if (!this.workers) throw new Error('AssetLoader has no workers: call AssetLoader.useWorkers');
    return this.workers;
  }

  /**
   * Resolve a parsed glTF model's materials and register it. This does not create any GPU
   * resources.
   */
  private static async registerGLTFModel(
    parsed: ParsedGLTFModel,
    assetId: string,
    materialResolver?: GLTFMaterialResolver,
    finish?: (model: GLTFModel) => void,
  ): Promise<void> {
    try {
      const { materials: sourceMaterials, meshes: parsedMeshes, ...rig } = parsed;
      const resolveMaterial =
        materialResolver ??
        ((material: ParsedGLTFMaterial, materialIndex: number) =>
          this.extractMaterial(material, assetId, materialIndex));
      // glTF materials are document-level and shared across primitives: each is converted
      // once and the primitives sharing it reference the same GLTFMaterial (and its textures)
      const materials = await Promise.all(sourceMaterials.map(resolveMaterial));
      const meshes: GLTFMesh[] = parsedMeshes.map((mesh) => ({
        ...mesh,
        primitives: mesh.primitives.map(({ geometry, material }) => ({
          geometry,
          material: material === undefined ? GLTF_DEFAULT_MATERIAL : materials[material],
        })),
      }));
      if (rig.instances.length === 0) {
        console.warn(`[AssetLoader] GLTF model has no renderable scene nodes: ${assetId}`);
      }

      const model: GLTFModel = { ...rig, meshes };
      finish?.(model);
      // The textures its materials sample are registered by now; whoever holds the model
      // holds them (AssetRegistry.hold)
      const metadata: AssetMetadata = {
        type: 'gltf',
        dependencies: [...gltfModelTextureIds(model)],
      };
      assetRegistry.register(assetId, model, metadata);

      console.log(`[AssetLoader] Successfully loaded GLTF model: ${assetId}`);
    } catch (error) {
      console.error(`[AssetLoader] Failed to load GLTF model ${assetId}:`, error);
      throw error;
    }
  }

  /**
   * Load a model whose materials a material family builds: register the textures (each under
   * its source's id, so a file shared with an asset loaded before is not loaded again), then
   * load the glb with the family's materials.
   *
   * An asset id already registered, or being loaded, is not loaded again: the id names the
   * asset, so a variant (other edits, other materials) needs an id of its own. `onProgress`
   * hears only the call that loads.
   */
  static loadFamilyModel(config: FamilyModelLoad): Promise<void> {
    const { assetId } = config;
    if (assetRegistry.reuse(assetId)) return Promise.resolve();
    let load = this.modelLoads.get(assetId);
    if (!load) {
      load = this.fetchFamilyModel(config).finally(() => this.modelLoads.delete(assetId));
      this.modelLoads.set(assetId, load);
    }
    return load;
  }

  private static readonly modelLoads = new Map<string, Promise<void>>();

  private static async fetchFamilyModel(config: FamilyModelLoad): Promise<void> {
    const { model, assetId, textures, posed, edits, priority = 'normal' } = config;
    const onProgress = config.onProgress ?? (() => {});
    const tally = new DownloadTally((progress) => onProgress({ phase: 'download', ...progress }));
    // The model downloads alongside the textures: every file's size is then known from the
    // first responses, and the glb is not left waiting on the last texture to start
    // Parsed on a worker as soon as its bytes are in, while the textures still load
    const parsed = model
      .read(tally.track())
      .then((bytes) =>
        this.assetWorkers().run('gltf', { source: { bytes: ownedBuffer(bytes) }, edits, posed }),
      );
    // Awaited only after the textures; mark it handled so a texture failure does not also
    // surface the model's rejection as unhandled
    parsed.catch(() => undefined);

    // In use from here on: a texture found loaded may lose its last user before the model is
    // registered and holds it
    for (const { id } of textures) assetRegistry.acquire(id);
    try {
      await Promise.all(
        textures.map(async (texture) => {
          // Registered under its source's id, so a file already loaded is not loaded again: a
          // character and the prop it carries share one preset and texture folder, the weapons one
          // texture folder between them, and re-decoding a set costs hundreds of MB.
          await this.loadTexture(texture, texture.id, priority, () => tally.track());
        }),
      );

      const parsedModel = await parsed;
      onProgress({ phase: 'processing', ...tally.progress() });
      await this.registerGLTFModel(parsedModel, assetId, config.resolveMaterial, config.finish);
    } finally {
      for (const { id } of textures) assetRegistry.release(id);
    }
  }

  /**
   * Attach clip files to a rigged model, in the order given: each URL is a glTF document
   * carrying a character's node hierarchy and its animations (hgrp-cook anim-convert
   * writes one per clip), joined onto the model by node path — the model glb itself never has
   * to be rewritten for a clip. The attached clips take the entry's name, which is how a
   * clip baked against another character is told apart in the list; a clip that is not the
   * model's own is expected to name bones it lacks, so only an own clip's dropped channels
   * are worth a warning.
   *
   * A clip name already attached to the model, or being attached, is not loaded again: every
   * caller asking for it waits on the one load.
   */
  static async loadGLTFClips(assetId: string, clips: readonly ClipSource[]): Promise<void> {
    const model = assetRegistry.getAssetDescriptor<'gltf'>(assetId)?.rawData as
      | GLTFModel
      | undefined;
    if (!model) {
      throw new Error(`[AssetLoader] ${assetId} is not a loaded glTF model`);
    }
    for (const entry of clips) {
      await this.loadGLTFClip(assetId, model, entry);
    }
  }

  private static readonly clipLoads = new Map<string, Promise<void>>();

  private static loadGLTFClip(assetId: string, model: GLTFModel, entry: ClipSource): Promise<void> {
    const attached = (model.animations ?? []).some(
      (clip) => clip.name === entry.name || clip.name === `${entry.name}#0`,
    );
    if (attached) return Promise.resolve();
    const key = `${assetId}\n${entry.name}`;
    let load = this.clipLoads.get(key);
    if (!load) {
      load = this.attachGLTFClip(assetId, model, entry).finally(() => this.clipLoads.delete(key));
      this.clipLoads.set(key, load);
    }
    return load;
  }

  private static async attachGLTFClip(
    assetId: string,
    model: GLTFModel,
    entry: ClipSource,
  ): Promise<void> {
    // Through its byte source like the model, so a published clip decodes the same way
    const bytes = ownedBuffer(await entry.source.read());
    const {
      animations: attached,
      droppedChannels,
      skeleton,
    } = await this.assetWorkers().run('clip', {
      bytes,
      modelPaths: modelNodePaths(model),
      withSkeleton: entry.fit !== undefined,
    });
    if (entry.fit && skeleton) {
      for (const clip of attached) await entry.fit(clip, skeleton);
    }
    model.animations = [...(model.animations ?? []), ...attached];
    attached.forEach((clip, i) => {
      clip.name = attached.length === 1 ? entry.name : `${entry.name}#${i}`;
      if (entry.tags?.length) clip.tags = new Set(entry.tags);
    });
    if (attached.length === 0) {
      console.warn(`[AssetLoader] ${assetId}: clip file ${entry.name} carries no animation`);
    }
    if (droppedChannels > 0) {
      const report = entry.own === false ? console.log : console.warn;
      report(
        `[AssetLoader] ${assetId}: clip ${entry.name} drives ${droppedChannels} channels on nodes the model lacks`,
      );
    }
  }

  /**
   * Extract one document-level GLTF material and load its embedded textures
   */
  private static async extractMaterial(
    source: ParsedGLTFMaterial,
    assetId: string,
    materialIndex: number,
  ): Promise<GLTFMaterial> {
    const material: GLTFMaterial = {
      ...source.factors,
      materialType: 'gltf',
      customShaderId: 'gltf_material_shader',
      materialKey: `gltf_${assetId}_mat_${materialIndex}`,
    };

    for (const key of GLTF_TEXTURE_SLOTS) {
      const image = source.images[key];
      if (!image) continue;
      const textureId = `${assetId}_${key}_mat${materialIndex}`;
      try {
        await this.loadImageTexture(image.bytes, textureId);
        material[key] = textureId;
      } catch (error) {
        console.warn(`[AssetLoader] Failed to load texture ${key} for ${assetId}:`, error);
      }
    }

    return material;
  }

  /**
   * An image file's texels as authored (assets/image/decode), decoded on the worker pool. Not
   * through `createImageBitmap`: a data texture's RGB must survive its alpha, which WebKit's
   * ImageBitmap does not keep.
   */
  static async decodeImage(bytes: Uint8Array): Promise<ImageData> {
    return imageDataOf(await this.assetWorkers().run('image', { bytes: ownedBuffer(bytes) }));
  }

  private static async loadImageTexture(bytes: Uint8Array, assetId: string): Promise<void> {
    const image = await this.decodeImage(bytes);
    const metadata: AssetMetadata = {
      type: 'texture',
      dependencies: [],
      memorySize: image.width * image.height * 4, // RGBA
    };
    assetRegistry.register(assetId, image, metadata);
  }

  /**
   * Get loaded asset by ID from registry
   * @param assetId Asset identifier
   * @returns Asset descriptor or undefined
   */
  static getAsset<T extends AssetType>(assetId: string): AssetDescriptor<T> | undefined {
    return assetRegistry.getAssetDescriptor(assetId) as AssetDescriptor<T> | undefined;
  }

  /**
   * Get asset CPU data by ID
   * @param assetId Asset identifier
   * @returns Asset CPU data or undefined
   */
  static getAssetData<T extends AssetType>(assetId: string): RawDataType<T> | undefined {
    return assetRegistry.getAssetData(assetId) as RawDataType<T> | undefined;
  }

  /**
   * Get all loaded assets from registry
   * @returns Array of all asset descriptors
   */
  static getAllAssets(): AssetDescriptor<AssetType>[] {
    return assetRegistry.getAllAssets() as AssetDescriptor<AssetType>[];
  }

  /**
   * Get assets by type from registry
   * @param type Asset type
   * @returns Array of assets of the specified type
   */
  static getAssetsByType<T extends AssetType>(type: T): AssetDescriptor<T>[] {
    return assetRegistry.getAssetsByType(type);
  }

  /**
   * Clear all loaded assets
   */
  static clearAssets(): void {
    assetRegistry.clearAssets();
    console.log('[AssetLoader] Cleared all assets');
  }

  /**
   * Get asset loading statistics
   * @returns Asset statistics
   */
  static getAssetStats(): AssetStats {
    const memoryStats = assetRegistry.getMemoryStats();
    return {
      total: memoryStats.assetCount,
      byType: memoryStats.byType,
      memoryUsage: memoryStats.totalMemory,
    };
  }
}

/**
 * Asset loading task types
 */
export type AssetLoadingTask =
  | {
      type: 'texture_url';
      url: string;
      assetId: string;
      priority?: 'low' | 'normal' | 'high';
    }
  | {
      type: 'texture_file';
      file: File;
      assetId: string;
      priority?: 'low' | 'normal' | 'high';
    }
  | {
      type: 'gltf_model_url';
      url: string;
      assetId: string;
      priority?: 'low' | 'normal' | 'high';
    };

/**
 * Asset statistics
 */
export interface AssetStats {
  total: number;
  byType: Record<AssetType, number>;
  memoryUsage: number;
}
