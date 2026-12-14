import { GeometryData, GeometryFactory, GeometryType } from '@renderer/geometry';
import { PMXModel } from '@renderer/assets/PMXModel';
import { BufferManager } from './BufferManager';
import { ServiceTokens } from './decorators/DIContainer';
import { Inject, Injectable } from './decorators/inject';
import { SmartResource } from './decorators/smartResource';
import { GPUResourceCoordinator } from './GPUResourceCoordinator';
import { type ResourceId, under } from './resourceGraph';
import { WebGPUResourceManager } from './ResourceManager';
import { BufferType, ResourceType } from './types/constant';
import {
  GeometryCacheItem,
  GeometryDataDescriptor,
  GeometryDescriptor,
  GeometryParams,
} from './types/geometry';

/**
 * Geometry Manager
 * Manages different types of geometries, including caching and resource management
 */
@Injectable(ServiceTokens.GEOMETRY_MANAGER)
export class GeometryManager {
  @Inject(ServiceTokens.BUFFER_MANAGER)
  private accessor bufferManager!: BufferManager;

  @Inject(ServiceTokens.GPU_RESOURCE_COORDINATOR)
  private accessor gpuResourceCoordinator!: GPUResourceCoordinator;

  // Files the geometries (SmartResource): a geometry's buffers are created under its id, so
  // they live as long as the geometry does
  @Inject(ServiceTokens.RESOURCE_MANAGER)
  private accessor resourceManager!: WebGPUResourceManager;

  /**
   * Create geometry from type and parameters
   * @param label Geometry label
   * @param descriptor Geometry descriptor
   * @returns Geometry cache item
   */
  @SmartResource(ResourceType.GEOMETRY, {
    cache: true,
  })
  createGeometry<T extends GeometryType>(
    id: ResourceId,
    descriptor: GeometryDescriptor<T>,
  ): GeometryCacheItem {
    const { type, params = {} as GeometryParams<T> } = descriptor;

    // Create geometry data
    const geometry = this.createGeometryData(type, params);
    return this.createCacheItem(id, geometry);
  }

  /**
   * Create geometry from existing geometry data
   * @param label Geometry label
   * @param descriptor Geometry data descriptor
   * @returns Geometry cache item
   */
  @SmartResource(ResourceType.GEOMETRY, {
    cache: true,
  })
  createGeometryFromData(id: ResourceId, descriptor: GeometryDataDescriptor): GeometryCacheItem {
    const { geometryData } = descriptor;
    return this.createCacheItem(id, geometryData);
  }

  /**
   * A draw's geometry (RenderData.geometryId, geometryData). The data under one id may be
   * replaced — a procedural mesh whose shape changes hands a new GeometryData object — and then
   * the geometry built from the old data is retired (a frame still drawing it keeps it valid)
   * and one is built from the new.
   */
  drawGeometry(id: ResourceId, geometryData: GeometryData): GeometryCacheItem {
    const cached = this.createGeometryFromData(id, { geometryData });
    if (cached.geometry === geometryData) return cached;
    this.resourceManager.graph.retire(id.id);
    return this.createGeometryFromData(id, { geometryData });
  }

  @SmartResource(ResourceType.GEOMETRY, {
    cache: true,
  })
  createPMXGeometry(
    geometryId: ResourceId,
    pmxModel: PMXModel,
    materialIndex: number,
  ): GeometryCacheItem {
    const material = pmxModel.materials[materialIndex];
    if (!material) {
      throw new Error(`PMX material ${materialIndex} not found`);
    }

    // Calculate face range for this material
    let faceStart = 0;
    for (let i = 0; i < materialIndex; i++) {
      faceStart += pmxModel.materials[i].faceCount;
    }
    const faceEnd = faceStart + material.faceCount;

    // Extract vertices and faces for this material
    const materialVertices: number[] = [];
    const materialIndices: number[] = [];
    const vertexMap = new Map<number, number>();

    // normalize vertices to fix skinning data
    const normalizedVertices = this.gpuResourceCoordinator.normalizeVertexData(pmxModel.vertices);

    const floatsPerVertex = 17; // 3+3+2+4+4+1

    // Process faces for this material
    for (let faceIndex = faceStart; faceIndex < faceEnd; faceIndex++) {
      const face = pmxModel.faces[faceIndex];
      if (!face) continue;

      const triangleIndices: number[] = [];

      // Process each vertex in the triangle
      for (const originalVertexIndex of face.indices) {
        let newVertexIndex = vertexMap.get(originalVertexIndex);

        if (newVertexIndex === undefined) {
          // 17 floats per vertex
          newVertexIndex = materialVertices.length / floatsPerVertex;

          const vertex = normalizedVertices[originalVertexIndex];
          if (vertex) {
            // Position (3 floats)
            materialVertices.push(vertex.position[0], vertex.position[1], vertex.position[2]);
            // Normal (3 floats)
            materialVertices.push(vertex.normal[0], vertex.normal[1], vertex.normal[2]);
            // UV (2 floats)
            materialVertices.push(vertex.uv[0], vertex.uv[1]);
            // Skin indices (4 floats)
            materialVertices.push(
              vertex.skinIndices[0],
              vertex.skinIndices[1],
              vertex.skinIndices[2],
              vertex.skinIndices[3],
            );
            // Skin weights (4 floats)
            materialVertices.push(
              vertex.skinWeights[0],
              vertex.skinWeights[1],
              vertex.skinWeights[2],
              vertex.skinWeights[3],
            );
            // Edge ratio (1 float)
            materialVertices.push(vertex.edgeRatio);
          }

          vertexMap.set(originalVertexIndex, newVertexIndex);
        }

        triangleIndices.push(newVertexIndex);
      }

      materialIndices.push(...triangleIndices);
    }

    // Ensure indices alignment
    const alignedIndices = [...materialIndices];
    if (alignedIndices.length % 2 !== 0) {
      alignedIndices.push(alignedIndices[alignedIndices.length - 1]);
    }

    // Create geometry data
    const geometryData = {
      vertices: new Float32Array(materialVertices),
      indices: new Uint16Array(alignedIndices),
      vertexCount: materialVertices.length / floatsPerVertex,
      indexCount: alignedIndices.length,
      primitiveType: 'triangle-list' as const,
      vertexFormat: 'pmx' as const,
      bounds: this.calculateBounds(materialVertices, floatsPerVertex),
    };

    const geometry = this.createGeometryFromData(geometryId, { geometryData });
    return geometry;
  }

  private calculateBounds(vertices: number[], stride: number) {
    if (vertices.length === 0) {
      return { min: [0, 0, 0], max: [0, 0, 0] };
    }

    let minX = vertices[0],
      minY = vertices[1],
      minZ = vertices[2];
    let maxX = vertices[0],
      maxY = vertices[1],
      maxZ = vertices[2];

    for (let i = 0; i < vertices.length; i += stride) {
      const x = vertices[i];
      const y = vertices[i + 1];
      const z = vertices[i + 2];

      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      minZ = Math.min(minZ, z);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      maxZ = Math.max(maxZ, z);
    }

    return {
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
    };
  }

  /**
   * Create geometry data
   * @param type Geometry type
   * @param params Geometry parameters
   * @returns Geometry data
   */
  private createGeometryData<T extends GeometryType>(
    type: T,
    params: GeometryParams<T>,
  ): GeometryData {
    return GeometryFactory.createGeometryDataByDescriptor({ type, params });
  }

  // struct GLTFMorphTargets in core/gltf_morphing.wgsl: vertex_count, target_count, two words
  // of padding up to the 16-byte alignment of the vec4 delta array
  private createMorphBuffer(id: ResourceId, geometry: GeometryData): GPUBuffer | undefined {
    const morph = geometry.morphTargets;
    if (!morph) return undefined;
    const buffer = this.bufferManager.createCustomBuffer(under(id, 'morph'), {
      type: BufferType.STORAGE,
      size: 16 + morph.deltas.byteLength,
      usage: GPUBufferUsage.STORAGE,
      mappedAtCreation: true,
    });
    const range = buffer.getMappedRange();
    new Uint32Array(range, 0, 2).set([geometry.vertexCount, morph.count]);
    new Float32Array(range, 16).set(morph.deltas);
    buffer.unmap();
    return buffer;
  }

  /**
   * Create cache item
   * @param label Geometry label
   * @param geometry Geometry data
   * @returns Geometry cache item
   */
  private createCacheItem(id: ResourceId, geometry: GeometryData): GeometryCacheItem {
    // Create vertex buffer
    const vertexBuffer = this.bufferManager.createVertexBuffer(under(id, 'vertices'), {
      data: geometry.vertices.buffer as ArrayBuffer,
    });

    if (!vertexBuffer) {
      throw new Error(`Failed to create vertex buffer for ${id.id}`);
    }

    // Create index buffer
    const indexBuffer = this.bufferManager.createIndexBuffer(under(id, 'indices'), {
      data: geometry.indices.buffer as ArrayBuffer,
    });

    if (!indexBuffer) {
      throw new Error(`Failed to create index buffer for ${id.id}`);
    }

    return {
      geometry,
      vertexBuffer,
      indexBuffer,
      morphBuffer: this.createMorphBuffer(id, geometry),
      vertexCount: geometry.vertexCount,
      indexCount: geometry.indexCount,
      indexFormat: geometry.indices instanceof Uint32Array ? 'uint32' : 'uint16',
      primitiveType: geometry.primitiveType,
      bounds: {
        min: geometry.bounds.min as [number, number, number],
        max: geometry.bounds.max as [number, number, number],
      },
    };
  }

  /**
   * Destroy manager
   */
  destroy(): void {
    // SmartResource handles cleanup automatically
  }
}
