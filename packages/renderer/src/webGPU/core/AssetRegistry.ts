/**
 * Asset Registry - Centralized CPU resource management
 * Manages loaded assets in CPU memory and their references
 * This follows the design principle of separating asset loading from GPU resource creation
 *
 * How long an asset stays (its lifecycle):
 * - 'persistent': for the page's lifetime (the effect library, shared entity models).
 * - 'scene' (default): while anything uses it. Its users are counted, never declared by
 *   hand: a mesh component using it acquires it on attach and releases it on detach, and a
 *   registered asset acquires its dependencies (a model its textures) until it is evicted.
 *   A count that drops to zero only makes the asset a candidate; `collect`, run by the
 *   renderer while no frame is encoding, evicts the candidates still unused, then tells
 *   `onEvicted` listeners so the GPU copies go too. An asset no one has used yet is no
 *   candidate, so one loaded ahead of the entity that will use it stays.
 */

import { GeometryData } from '@renderer/geometry/GeometryFactory';
import { GLTFModel } from '../../assets/GltfModel';
import { PMXModel } from '@renderer/assets/PMXModel';
import { WebGPUMaterialDescriptor } from '@renderer/material/types';
import type { CompressedTexture } from '../../assets/ktx2/types';
import type { RawTexture } from '../../assets/rawTexture';

export type AssetLifecycle = 'scene' | 'persistent';

export interface AssetDescriptor<T extends AssetType = AssetType> {
  id: string;
  type: T;
  rawData: RawDataType<T>; // Raw parsed data
  gpuHandle: unknown | null; // GPU resource handle (created lazily)
  lifecycle: AssetLifecycle;
  lastAccess: number; // LRU management
  memorySize: number; // CPU memory usage
  dependencies: string[]; // Asset dependencies
  loadTime: number;
}

// Mapping from AssetType to its raw data type
export interface AssetRawDataTypeMap {
  pmx_model: PMXModel;
  pmx_material: PMXModel;
  texture: HTMLImageElement | ImageData | CompressedTexture | RawTexture;
  material: WebGPUMaterialDescriptor;
  mesh: GeometryData;
  geometry: GeometryData;
  gltf: GLTFModel;
}

// RawDataType picks the mapped type by key, or unknown if not mapped
export type RawDataType<T extends AssetType> = T extends keyof AssetRawDataTypeMap
  ? AssetRawDataTypeMap[T]
  : unknown;

export type AssetType =
  | 'mesh'
  | 'texture'
  | 'material'
  | 'pmx_model'
  | 'pmx_material'
  | 'geometry'
  | 'gltf';

export interface AssetMetadata {
  type: AssetType;
  // Registered assets this one uses (a model's textures): held while this one is registered
  dependencies: string[];
  memorySize?: number;
  lifecycle?: AssetLifecycle;
}

/**
 * Asset Registry - Manages CPU resources and their lifecycle
 */
export class AssetRegistry {
  private assets: Map<string, AssetDescriptor<AssetType>> = new Map();
  private memoryUsage: number = 0;
  // Users per asset id; kept apart from the descriptors so a use may begin before the load ends
  private readonly users = new Map<string, number>();
  private readonly candidates = new Set<string>();
  private readonly evictionListeners = new Set<(assetId: string) => void>();

  /**
   * Register a loaded asset
   */
  register<T extends AssetType>(
    assetId: string,
    parsedData: RawDataType<T>,
    metadata: AssetMetadata,
  ): AssetDescriptor<T> {
    const memorySize = metadata.memorySize || this.calculateSize(parsedData);
    // Registered again: the new data replaces the old, which may still be the same object
    const previous = this.assets.get(assetId);
    if (previous) this.drop(previous, previous.rawData !== parsedData);

    const descriptor: AssetDescriptor<T> = {
      id: assetId,
      type: metadata.type as T,
      rawData: parsedData,
      gpuHandle: null,
      lifecycle:
        previous?.lifecycle === 'persistent' ? 'persistent' : (metadata.lifecycle ?? 'scene'),
      lastAccess: Date.now(),
      memorySize,
      dependencies: metadata.dependencies || [],
      loadTime: Date.now(),
    };

    this.assets.set(assetId, descriptor);
    for (const dependency of descriptor.dependencies) this.acquire(dependency);
    this.memoryUsage += memorySize;

    console.log(`[AssetRegistry] Registered asset: ${assetId} (${metadata.type})`);
    return descriptor;
  }

  /**
   * Get asset descriptor by ID
   */
  getAssetDescriptor<T extends AssetType>(assetId: string): AssetDescriptor<T> | undefined {
    const descriptor = this.assets.get(assetId);
    if (descriptor) {
      descriptor.lastAccess = Date.now();
    }
    return descriptor as AssetDescriptor<T> | undefined;
  }

  /**
   * Get asset CPU data by ID
   */
  getAssetData(assetId: string) {
    const descriptor = this.assets.get(assetId);
    return descriptor?.rawData;
  }

  /** One more user of `assetId`. Called by what uses the asset (a mesh component), only. */
  acquire(assetId: string): void {
    this.users.set(assetId, (this.users.get(assetId) ?? 0) + 1);
    this.candidates.delete(assetId);
  }

  /** One user fewer; the last one makes the asset a candidate for the next `collect`. */
  release(assetId: string): void {
    const users = (this.users.get(assetId) ?? 0) - 1;
    if (users > 0) {
      this.users.set(assetId, users);
      return;
    }
    this.users.delete(assetId);
    this.candidates.add(assetId);
  }

  /**
   * Whether `assetId` is registered, so that a loader need not load it. One its last user left
   * is kept then as if just loaded: whoever asked for it uses it later than the next `collect`.
   */
  reuse(assetId: string): boolean {
    this.candidates.delete(assetId);
    return this.assets.has(assetId);
  }

  /** Keeps `assetId` for the page's lifetime, whoever uses it. */
  persist(assetId: string): void {
    const descriptor = this.assets.get(assetId);
    if (!descriptor) throw new Error(`[AssetRegistry] persist: ${assetId} is not registered`);
    descriptor.lifecycle = 'persistent';
  }

  /** Called with the id of every evicted asset; returns the unsubscribe. */
  onEvicted(listener: (assetId: string) => void): () => void {
    this.evictionListeners.add(listener);
    return () => this.evictionListeners.delete(listener);
  }

  /**
   * Evicts the scene assets whose last user went and that no one took up since, and those
   * their eviction leaves unused in turn (a model's textures).
   */
  collect(): void {
    while (this.candidates.size > 0) {
      const [assetId] = this.candidates;
      this.candidates.delete(assetId);
      const descriptor = this.assets.get(assetId);
      if (!descriptor || descriptor.lifecycle === 'persistent' || this.users.has(assetId)) {
        continue;
      }
      this.drop(descriptor);
      console.log(`[AssetRegistry] Evicted asset: ${assetId}`);
      for (const listener of this.evictionListeners) listener(assetId);
    }
  }

  // Removes a descriptor and gives back what it held
  private drop(descriptor: AssetDescriptor<AssetType>, closeData = true): void {
    this.assets.delete(descriptor.id);
    this.memoryUsage -= descriptor.memorySize;
    if (closeData && descriptor.type === 'texture') {
      (descriptor.rawData as { close?: () => void }).close?.();
    }
    for (const dependency of descriptor.dependencies) this.release(dependency);
  }

  /**
   * Set GPU handle for asset (called by GPU resource manager)
   */
  setGPUHandle(assetId: string, gpuHandle: unknown): boolean {
    const descriptor = this.assets.get(assetId);
    if (!descriptor) {
      return false;
    }

    descriptor.gpuHandle = gpuHandle;
    return true;
  }

  /**
   * Get GPU handle for asset
   */
  getGPUHandle(assetId: string): unknown | null {
    const descriptor = this.assets.get(assetId);
    return descriptor?.gpuHandle || null;
  }

  /**
   * Get all assets by type
   */
  getAssetsByType<T extends AssetType>(type: T): AssetDescriptor<T>[] {
    return Array.from(this.assets.values()).filter(
      (asset) => asset.type === type,
    ) as AssetDescriptor<T>[];
  }

  /**
   * Get all loaded assets
   */
  getAllAssets(): AssetDescriptor<AssetType>[] {
    return Array.from(this.assets.values());
  }

  /**
   * Remove asset from registry
   */
  removeAsset(assetId: string): boolean {
    const descriptor = this.assets.get(assetId);
    if (!descriptor) {
      return false;
    }

    this.drop(descriptor);

    console.log(`[AssetRegistry] Removed asset: ${assetId}`);
    return true;
  }

  /**
   * Clear all assets
   */
  clearAssets(): void {
    this.assets.clear();
    this.users.clear();
    this.candidates.clear();
    this.memoryUsage = 0;
    console.log('[AssetRegistry] Cleared all assets');
  }

  /**
   * Get memory usage statistics
   */
  getMemoryStats(): {
    totalMemory: number;
    assetCount: number;
    byType: Record<AssetType, number>;
  } {
    const byType = {} as Record<AssetType, number>;

    for (const asset of this.assets.values()) {
      byType[asset.type] = (byType[asset.type] || 0) + 1;
    }

    return {
      totalMemory: this.memoryUsage,
      assetCount: this.assets.size,
      byType,
    };
  }

  /**
   * Calculate memory size of data: the bytes of every typed array and ArrayBuffer it holds.
   * A model's vertex and animation data is all typed arrays, so the walk counts what occupies
   * memory without serializing it: a character model holds megabytes of them, and views'
   * shared buffer is counted once.
   */
  private calculateSize(data: unknown): number {
    if (typeof data === 'string') {
      return data.length * 2; // UTF-16
    }
    let bytes = 0;
    const seen = new Set<object>();
    const stack: unknown[] = [data];
    while (stack.length > 0) {
      const value = stack.pop();
      if (typeof value !== 'object' || value === null || seen.has(value)) {
        continue;
      }
      seen.add(value);
      if (value instanceof ArrayBuffer) {
        bytes += value.byteLength;
      } else if (ArrayBuffer.isView(value)) {
        if (!seen.has(value.buffer)) {
          seen.add(value.buffer);
          bytes += value.buffer.byteLength;
        }
      } else if (value instanceof Map) {
        for (const entry of value.values()) stack.push(entry);
      } else if (value instanceof Set) {
        for (const entry of value) stack.push(entry);
      } else if (Array.isArray(value)) {
        for (const entry of value) stack.push(entry);
      } else if (Object.getPrototypeOf(value) === Object.prototype) {
        for (const entry of Object.values(value)) stack.push(entry);
      }
    }
    return bytes;
  }
}

// Global asset registry instance
export const assetRegistry = new AssetRegistry();
// Exposed for the browser console; globalThis keeps the module importable outside a page
(globalThis as { assetRegistry?: AssetRegistry }).assetRegistry = assetRegistry;
