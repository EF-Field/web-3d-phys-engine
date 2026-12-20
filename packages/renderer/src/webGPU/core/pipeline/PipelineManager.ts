import { BindGroupManager } from '../BindGroupManager';
import { Inject, Injectable, ServiceTokens } from '../decorators';
import type { MaterialFamilies, MaterialFamily } from '../materialFamily';
import { PMXMaterialProcessor } from '../PMXMaterialProcessor';
import { WebGPUResourceManager } from '../ResourceManager';
import { ShaderManager } from '../shaders/ShaderManager';
import { CompiledShader } from '../shaders/types/shader';
import { BindGroupLayoutDescriptor } from '../types';
import { WebGPUContext } from '../WebGPUContext';
import { gpuBlendStateFor } from './blendStates';
import { createGltfVertexBufferLayout } from './vertexLayouts';
import {
  BindGroupLayoutName,
  BindGroupLayoutOrder,
  GpuPipelineKey,
  PipelineCompile,
  SemanticPipelineKey,
  convertToGpuPipelineKey,
  generateGpuCacheKey,
  generateSemanticCacheKey,
} from './types';
import { persistent } from '../resourceGraph';
import { getOrCreateShadingFrameBindGroupLayout } from '../shadingResources';
import { sceneDepthCompare } from '../../../frame/sceneDepth';

// Simple cache entry for dual-layer cache
interface SimpleCacheEntry {
  pipeline: GPURenderPipeline;
  lastUsed: number;
  useCount: number;
}

/**
 * Advanced Pipeline Manager for WebGPU with dual-layer caching
 * Manages pipeline creation, caching, and optimization with semantic-to-GPU mapping
 */
@Injectable(ServiceTokens.PIPELINE_MANAGER)
export class PipelineManager {
  @Inject(ServiceTokens.SHADER_MANAGER)
  private accessor shaderManager!: ShaderManager;

  @Inject(ServiceTokens.BIND_GROUP_MANAGER)
  private accessor bindGroupManager!: BindGroupManager;

  @Inject(ServiceTokens.WEBGPU_CONTEXT)
  private accessor context!: WebGPUContext;

  @Inject(ServiceTokens.RESOURCE_MANAGER)
  private accessor resourceManager!: WebGPUResourceManager;

  @Inject(ServiceTokens.PMX_MATERIAL_PROCESSOR)
  private accessor pmxMaterialProcessor!: PMXMaterialProcessor; // PMXMaterialProcessor type

  @Inject(ServiceTokens.MATERIAL_FAMILIES)
  private accessor families!: MaterialFamilies;

  // Dual-layer cache system for render pipelines
  private semanticCache = new Map<string, SimpleCacheEntry>();
  private gpuCache = new Map<string, SimpleCacheEntry>();
  private gpuCompiling = new Map<string, Promise<GPURenderPipeline>>();
  private semanticToGpuMap = new Map<string, string>();

  // Cache statistics
  private maxCacheSize = 100;
  private semanticCacheHitCount = 0;
  private semanticCacheMissCount = 0;
  private gpuCacheHitCount = 0;
  private gpuCacheMissCount = 0;

  private get device(): GPUDevice {
    return this.context.getDevice();
  }

  /**
   * Get pipeline using semantic key
   * This is the main method for ECS systems. `compile` is how a missing pipeline is built:
   * 'sync' for a frame that draws with it now, 'async' for a preload (RenderPipelineCache).
   */
  async getPipeline(
    semanticKey: SemanticPipelineKey,
    compile: PipelineCompile = 'sync',
  ): Promise<GPURenderPipeline> {
    const semanticId = generateSemanticCacheKey(semanticKey);

    // Check semantic cache first
    const semanticEntry = this.semanticCache.get(semanticId);
    if (semanticEntry) {
      this.semanticCacheHitCount++;
      semanticEntry.lastUsed = Date.now();
      semanticEntry.useCount++;
      return semanticEntry.pipeline;
    }

    // Semantic cache miss
    this.semanticCacheMissCount++;

    // Get or create GPU key
    let gpuId = this.semanticToGpuMap.get(semanticId);
    if (!gpuId) {
      const gpuKey = convertToGpuPipelineKey(semanticKey);
      gpuId = generateGpuCacheKey(gpuKey);
      this.semanticToGpuMap.set(semanticId, gpuId);
    }

    // Get or create GPU pipeline
    const pipeline = await this.getOrCreateGpuPipeline(gpuId, semanticKey, compile);

    // Cache in semantic layer
    this.cacheSemanticPipeline(semanticId, pipeline);

    return pipeline;
  }

  /**
   * Get or create GPU pipeline
   */
  private async getOrCreateGpuPipeline(
    gpuId: string,
    semanticKey: SemanticPipelineKey,
    compile: PipelineCompile,
  ): Promise<GPURenderPipeline> {
    // Check GPU cache
    const gpuEntry = this.gpuCache.get(gpuId);
    if (gpuEntry) {
      this.gpuCacheHitCount++;
      gpuEntry.lastUsed = Date.now();
      gpuEntry.useCount++;
      return gpuEntry.pipeline;
    }

    // GPU cache miss
    this.gpuCacheMissCount++;

    // A preload's compile still in flight serves every request for its key, a frame's too:
    // building the same pipeline a second time would only stall that frame
    const compiling = this.gpuCompiling.get(gpuId);
    if (compiling) {
      return compiling;
    }

    const gpuKey = convertToGpuPipelineKey(semanticKey);
    const created = this.createGpuPipeline(gpuKey, semanticKey, compile).then((pipeline) => {
      this.cacheGpuPipeline(gpuId, pipeline);
      return pipeline;
    });
    if (compile === 'async') {
      this.gpuCompiling.set(gpuId, created);
      void created.finally(() => this.gpuCompiling.delete(gpuId)).catch(() => undefined);
    }
    return created;
  }

  /**
   * Create GPU pipeline from GPU key
   */
  private async createGpuPipeline(
    gpuKey: GpuPipelineKey,
    semanticKey: SemanticPipelineKey,
    compile: PipelineCompile,
  ): Promise<GPURenderPipeline> {
    // Create shader modules
    const shaderModules = this.shaderManager.safeGetShaderModule(gpuKey.customShaderId);

    // Create pipeline layout
    const layout = await this.createPipelineLayoutFromGpuKey(gpuKey, semanticKey);

    // Create vertex buffer layout
    const vertexBuffers = this.createVertexBufferLayoutsFromGpuKey(gpuKey);

    // Create render pipeline descriptor.
    // gpuKey.shaderDefines are cache-key discriminators only — they must NOT be passed as
    // pipeline `constants`: WebGPU rejects any constant whose name has no matching
    // `override` declaration in the shader module, so a define name that no shader declares
    // (e.g. ALPHA_MODE_MASK) invalidates the whole pipeline.
    const descriptor: GPURenderPipelineDescriptor = {
      layout,
      vertex: {
        module: shaderModules,
        entryPoint: 'vs_main',
        buffers: vertexBuffers,
      },
      fragment: {
        module: shaderModules,
        entryPoint: 'fs_main',
        targets: this.createColorTargetsFromGpuKey(gpuKey),
      },
      primitive: this.createPrimitiveStateFromGpuKey(gpuKey),
      depthStencil: this.createDepthStencilStateFromGpuKey(gpuKey),
      multisample: this.createMultisampleState(),
      label: `pipeline_${generateGpuCacheKey(gpuKey)}`,
    };

    return compile === 'async'
      ? this.device.createRenderPipelineAsync(descriptor)
      : this.device.createRenderPipeline(descriptor);
  }

  /**
   * Create multisample state
   */
  private createMultisampleState(): GPUMultisampleState {
    return {
      count: 1,
      mask: 0xffffffff,
      alphaToCoverageEnabled: false,
    };
  }

  /**
   * Convert shader defines to numbers for WebGPU constants
   */
  private convertShaderDefinesToNumbers(defines: string[]): Record<string, number> {
    const result: Record<string, number> = {};
    defines.forEach((define) => {
      result[define] = 1;
    });
    return result;
  }

  /**
   * Get pipeline cache statistics
   */
  getCacheStats(): {
    semantic: {
      size: number;
      hitCount: number;
      missCount: number;
      hitRate: number;
    };
    gpu: {
      size: number;
      hitCount: number;
      missCount: number;
      hitRate: number;
    };
    mapping: {
      size: number;
    };
  } {
    const semanticTotal = this.semanticCacheHitCount + this.semanticCacheMissCount;
    const gpuTotal = this.gpuCacheHitCount + this.gpuCacheMissCount;

    return {
      semantic: {
        size: this.semanticCache.size,
        hitCount: this.semanticCacheHitCount,
        missCount: this.semanticCacheMissCount,
        hitRate: semanticTotal > 0 ? this.semanticCacheHitCount / semanticTotal : 0,
      },
      gpu: {
        size: this.gpuCache.size,
        hitCount: this.gpuCacheHitCount,
        missCount: this.gpuCacheMissCount,
        hitRate: gpuTotal > 0 ? this.gpuCacheHitCount / gpuTotal : 0,
      },
      mapping: {
        size: this.semanticToGpuMap.size,
      },
    };
  }

  /**
   * Clear pipeline cache
   */
  clearCache(): void {
    this.semanticCache.clear();
    this.gpuCache.clear();
    this.semanticToGpuMap.clear();
    this.semanticCacheHitCount = 0;
    this.semanticCacheMissCount = 0;
    this.gpuCacheHitCount = 0;
    this.gpuCacheMissCount = 0;
  }

  /**
   * Set maximum cache size
   */
  setMaxCacheSize(size: number): void {
    this.maxCacheSize = size;

    // Evict pipelines if current size exceeds new limit
    while (this.semanticCache.size > this.maxCacheSize) {
      this.evictLeastUsedSemanticPipeline();
    }
    while (this.gpuCache.size > this.maxCacheSize) {
      this.evictLeastUsedGpuPipeline();
    }
  }

  // ===== GPU Layer Methods =====

  /**
   * Create pipeline layout based on shader type with switch-case structure
   * Each shader type has its own specific bind group layout requirements
   */
  private async createPipelineLayoutFromGpuKey(
    gpuKey: GpuPipelineKey,
    semanticKey?: SemanticPipelineKey,
  ): Promise<GPUPipelineLayout> {
    const bindGroupLayouts: GPUBindGroupLayout[] = [];

    // A material family's pipeline: TIME + MVP + the family's material group (resolved from the
    // shader id) + the per-frame globals
    const family = this.families.forShaderId(gpuKey.customShaderId);
    if (family) {
      await this.addFamilyBindGroups(bindGroupLayouts, gpuKey, family);
    } else {
      switch (gpuKey.customShaderId) {
        case 'pmx_material_shader':
          // PMX Pipeline: TIME + MVP + PMX_MATERIAL + PMX_ANIMATION
          await this.addPmxBindGroups(bindGroupLayouts, gpuKey);
          break;

        case 'gltf_material_shader':
          // GLTF Pipeline: TIME + MVP + GLTF_PBR_MATERIAL + the shading frame
          await this.addGltfBindGroups(bindGroupLayouts, gpuKey);
          break;

        default:
          if (this.shaderManager.readsShadingFrame(gpuKey.customShaderId)) {
            await this.addShadingFrameBindGroups(bindGroupLayouts, gpuKey);
            break;
          }
          // Standard Pipeline: TIME + MVP + TEXTURE + MATERIAL + optional groups
          await this.addStandardBindGroups(bindGroupLayouts, gpuKey, semanticKey);
          break;
      }
    }

    return this.device.createPipelineLayout({
      bindGroupLayouts,
      label: `pipeline_layout_${generateGpuCacheKey(gpuKey)}`,
    });
  }

  /**
   * Add PMX-specific bind groups
   */
  private async addPmxBindGroups(
    bindGroupLayouts: GPUBindGroupLayout[],
    gpuKey: GpuPipelineKey,
  ): Promise<void> {
    // Group 0: Time uniforms
    const timeLayout = await this.getOrCreateBindGroupLayoutByOrder(
      BindGroupLayoutOrder.TIME,
      gpuKey,
    );
    if (timeLayout) {
      bindGroupLayouts.push(timeLayout);
    }

    // Group 1: MVP matrices
    const mvpLayout = await this.getOrCreateBindGroupLayoutByOrder(
      BindGroupLayoutOrder.MVP,
      gpuKey,
    );
    if (mvpLayout) {
      bindGroupLayouts.push(mvpLayout);
    }

    // Group 2: PMX Material layout (using PMXMaterialProcessor's specialized layout)
    const pmxMaterialLayout = this.bindGroupManager.getBindGroupLayout(
      'pmxMaterialBindGroupLayout',
    );
    if (!pmxMaterialLayout) {
      throw new Error('PMX Material bind group layout not found');
    }
    bindGroupLayouts.push(pmxMaterialLayout);

    // Group 3: PMX Animation layout (using PMXAnimationBufferManager's specialized layout)
    const pmxAnimationLayout = this.bindGroupManager.getBindGroupLayout(
      'pmxAnimationBindGroupLayout',
    );
    if (!pmxAnimationLayout) {
      throw new Error('PMX Animation bind group layout not found');
    }
    bindGroupLayouts.push(pmxAnimationLayout);
  }

  /**
   * Add GLTF-specific bind groups
   */
  private async addGltfBindGroups(
    bindGroupLayouts: GPUBindGroupLayout[],
    gpuKey: GpuPipelineKey,
  ): Promise<void> {
    // Group 0: Time uniforms
    const timeLayout = await this.getOrCreateBindGroupLayoutByOrder(
      BindGroupLayoutOrder.TIME,
      gpuKey,
    );
    if (timeLayout) {
      bindGroupLayouts.push(timeLayout);
    }

    // Group 1: MVP matrices
    const mvpLayout = await this.getOrCreateBindGroupLayoutByOrder(
      BindGroupLayoutOrder.MVP,
      gpuKey,
    );
    if (mvpLayout) {
      bindGroupLayouts.push(mvpLayout);
    }

    // Group 2: GLTF PBR Material layout with textures and samplers
    const gltfMaterialLayout = this.createGltfMaterialBindGroupLayout();
    bindGroupLayouts.push(gltfMaterialLayout);

    // Group 3: the shading frame (scene lighting, environment, key light shadows)
    bindGroupLayouts.push(getOrCreateShadingFrameBindGroupLayout(this.bindGroupManager));
  }

  /**
   * A regular-material shader that reads the shading frame: TIME + MVP + MATERIAL (in the
   * texture group's place) + the shading frame
   */
  private async addShadingFrameBindGroups(
    bindGroupLayouts: GPUBindGroupLayout[],
    gpuKey: GpuPipelineKey,
  ): Promise<void> {
    for (const order of [
      BindGroupLayoutOrder.TIME,
      BindGroupLayoutOrder.MVP,
      BindGroupLayoutOrder.MATERIAL,
    ]) {
      const layout = await this.getOrCreateBindGroupLayoutByOrder(order, gpuKey);
      if (layout) bindGroupLayouts.push(layout);
    }
    bindGroupLayouts.push(getOrCreateShadingFrameBindGroupLayout(this.bindGroupManager));
  }

  /**
   * Add a material family's bind groups (the material group from the family, as its binder
   * lays it out)
   */
  private async addFamilyBindGroups(
    bindGroupLayouts: GPUBindGroupLayout[],
    gpuKey: GpuPipelineKey,
    family: MaterialFamily,
  ): Promise<void> {
    // Group 0: Time uniforms
    const timeLayout = await this.getOrCreateBindGroupLayoutByOrder(
      BindGroupLayoutOrder.TIME,
      gpuKey,
    );
    if (timeLayout) {
      bindGroupLayouts.push(timeLayout);
    }

    // Group 1: MVP matrices
    const mvpLayout = await this.getOrCreateBindGroupLayoutByOrder(
      BindGroupLayoutOrder.MVP,
      gpuKey,
    );
    if (mvpLayout) {
      bindGroupLayouts.push(mvpLayout);
    }

    // Group 2: the family's material group
    bindGroupLayouts.push(family.materialLayout(gpuKey.customShaderId ?? ''));

    // Group 3: per-frame globals (prepass depth for the screen-space rim)
    bindGroupLayouts.push(getOrCreateShadingFrameBindGroupLayout(this.bindGroupManager));
  }

  /**
   * Add standard bind groups for default shaders
   */
  private async addStandardBindGroups(
    bindGroupLayouts: GPUBindGroupLayout[],
    gpuKey: GpuPipelineKey,
    semanticKey?: SemanticPipelineKey,
  ): Promise<void> {
    // Standard Pipeline: Always create the first 4 bind groups in fixed order
    const fixedBindGroups = [
      BindGroupLayoutOrder.TIME,
      BindGroupLayoutOrder.MVP,
      BindGroupLayoutOrder.TEXTURE,
      BindGroupLayoutOrder.MATERIAL,
    ];

    for (const bindGroupOrder of fixedBindGroups) {
      const layout = await this.getOrCreateBindGroupLayoutByOrder(bindGroupOrder, gpuKey);
      if (layout) {
        bindGroupLayouts.push(layout);
      }
    }

    // Add optional bind groups based on requirements
    const optionalBindGroups = this.determineOptionalBindGroups(gpuKey, semanticKey);
    for (const bindGroupOrder of optionalBindGroups) {
      const layout = await this.getOrCreateBindGroupLayoutByOrder(bindGroupOrder, gpuKey);
      if (layout) {
        bindGroupLayouts.push(layout);
      }
    }
  }

  /**
   * Create GLTF PBR Material bind group layout
   * Based on gltf_bindings.wgsl: Group 2 with material uniforms and textures
   */
  private createGltfMaterialBindGroupLayout(): GPUBindGroupLayout {
    const layoutId = 'gltfPbrMaterialBindGroupLayout';

    // Check if layout already exists
    const existingLayout = this.bindGroupManager.getBindGroupLayout(layoutId);
    if (existingLayout) {
      return existingLayout;
    }

    // Create GLTF PBR Material bind group layout
    // Group 2: PBR Material uniforms and textures (based on gltf_bindings.wgsl)
    const layout = this.bindGroupManager.createBindGroupLayout(persistent(layoutId), {
      entries: [
        // Material uniforms
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        // Base color texture and sampler
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float' },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: 'filtering' },
        },
        // Metallic roughness texture and sampler
        {
          binding: 3,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float' },
        },
        {
          binding: 4,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: 'filtering' },
        },
        // Normal texture and sampler
        {
          binding: 5,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float' },
        },
        {
          binding: 6,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: 'filtering' },
        },
        // Occlusion texture and sampler
        {
          binding: 7,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float' },
        },
        {
          binding: 8,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: 'filtering' },
        },
        // Emissive texture and sampler
        {
          binding: 9,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float' },
        },
        {
          binding: 10,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: 'filtering' },
        },
      ],
      label: layoutId,
    });

    return layout;
  }

  /**
   * Determine optional bind groups based on shader requirements
   * The first 4 bind groups are always included, this determines additional ones
   */
  private determineOptionalBindGroups(
    gpuKey: GpuPipelineKey,
    semanticKey?: SemanticPipelineKey,
  ): BindGroupLayoutOrder[] {
    const optionalGroups: BindGroupLayoutOrder[] = [];

    // Check if custom shader has specific requirements
    if (semanticKey?.customShaderId) {
      const customShader = this.shaderManager.getCompiledShader(semanticKey.customShaderId);
      if (customShader) {
        return this.determineOptionalBindGroupsFromCustomShader(customShader);
      }
    }

    // Add lighting bind group if needed
    if (this.needsLightingUniforms(gpuKey)) {
      optionalGroups.push(BindGroupLayoutOrder.LIGHTING);
    }

    return optionalGroups;
  }

  /**
   * Determine optional bind groups from custom shader requirements
   */
  private determineOptionalBindGroupsFromCustomShader(
    customShader: CompiledShader,
  ): BindGroupLayoutOrder[] {
    const optionalGroups: BindGroupLayoutOrder[] = [];
    const defines = customShader.metadata.defines || {};

    // Map shader defines to optional bind groups
    // Note: TIME, MVP, TEXTURE, MATERIAL are always included, so we only check for additional ones

    // Check for lighting-related defines
    if (defines.ENABLE_LIGHTING || defines.LIGHTING || defines.PBR || defines.LIGHT) {
      optionalGroups.push(BindGroupLayoutOrder.LIGHTING);
    }

    // Check for other optional features that might require additional bind groups
    if (defines.ENABLE_SHADOWS || defines.SHADOW_MAP) {
      // Future: Add shadow map bind group when implemented
      // optionalGroups.push(BindGroupLayoutOrder.SHADOW_MAP);
    }

    if (defines.ENABLE_ENVIRONMENT_MAPPING || defines.ENVIRONMENT_MAP) {
      // Future: Add environment map bind group when implemented
      // optionalGroups.push(BindGroupLayoutOrder.ENVIRONMENT_MAP);
    }

    return optionalGroups;
  }

  /**
   * Check if pipeline needs lighting uniforms
   */
  private needsLightingUniforms(gpuKey: GpuPipelineKey): boolean {
    return gpuKey.shaderDefines.some(
      (define) => define.includes('LIGHTING') || define.includes('PBR') || define.includes('LIGHT'),
    );
  }

  /**
   * Get or create bind group layout by order
   */
  private async getOrCreateBindGroupLayoutByOrder(
    bindGroupOrder: BindGroupLayoutOrder,
    gpuKey: GpuPipelineKey,
  ): Promise<GPUBindGroupLayout | null> {
    const layoutId = this.getBindGroupLayoutId(bindGroupOrder);

    // Try to get existing layout from resource manager
    const existingLayout = this.resourceManager.getBindGroupLayoutResource(layoutId);
    if (existingLayout) {
      return existingLayout.layout;
    }

    // Create new layout based on order
    const layout = this.createBindGroupLayoutByOrder(bindGroupOrder, gpuKey);

    return layout;
  }

  /**
   * Get bind group layout ID from order
   */
  private getBindGroupLayoutId(bindGroupOrder: BindGroupLayoutOrder): string {
    switch (bindGroupOrder) {
      case BindGroupLayoutOrder.TIME:
        return BindGroupLayoutName.TIME;
      case BindGroupLayoutOrder.MVP:
        return BindGroupLayoutName.MVP;
      case BindGroupLayoutOrder.TEXTURE:
        return BindGroupLayoutName.TEXTURE;
      case BindGroupLayoutOrder.MATERIAL:
        return BindGroupLayoutName.MATERIAL;
      case BindGroupLayoutOrder.LIGHTING:
        return BindGroupLayoutName.LIGHTING;
      default:
        return `customBindGroupLayout_${bindGroupOrder}`;
    }
  }

  /**
   * Create bind group layout by order
   */
  private createBindGroupLayoutByOrder(
    bindGroupOrder: BindGroupLayoutOrder,
    gpuKey: GpuPipelineKey,
  ): GPUBindGroupLayout | null {
    const entries: BindGroupLayoutDescriptor['entries'] = [];
    const layoutId = this.getBindGroupLayoutId(bindGroupOrder);

    switch (bindGroupOrder) {
      case BindGroupLayoutOrder.TIME:
        // Group 0: Time uniforms (per-frame changes)
        entries.push({
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE,
          buffer: { type: 'uniform' },
        });
        break;

      case BindGroupLayoutOrder.MVP:
        // Group 1: MVP matrices (camera changes)
        entries.push({
          binding: 0,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: 'uniform' },
        });
        break;

      case BindGroupLayoutOrder.TEXTURE:
        // Group 2: Texture resources (material type changes)
        // This group is always present but may be empty for non-textured materials
        entries.push({
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE,
          texture: { sampleType: 'float' },
        });
        entries.push({
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE,
          sampler: { type: 'filtering' },
        });
        break;

      case BindGroupLayoutOrder.MATERIAL:
        // Group 3: Material uniforms (per-object changes)
        // Standard material layout only - PMX materials use their own layout
        entries.push({
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        });
        break;

      case BindGroupLayoutOrder.LIGHTING:
        // Group 4: Lighting uniforms (optional)
        entries.push({
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        });
        break;

      default:
        console.warn(`Unknown bind group order: ${bindGroupOrder}`);
        return null;
    }

    const layout = this.bindGroupManager.createBindGroupLayout(persistent(layoutId), {
      entries,
      label: layoutId,
    });

    return layout;
  }

  /**
   * Create vertex buffer layouts based on vertex attributes in an optimized way.
   */
  private createVertexBufferLayoutsFromGpuKey(gpuKey: GpuPipelineKey): GPUVertexBufferLayout[] {
    // Handle GLTF vertex layout (a material family renders glTF-converted geometry, so it
    // shares the same fixed glTF layout)
    if (
      gpuKey.customShaderId === 'gltf_material_shader' ||
      this.families.forShaderId(gpuKey.customShaderId)
    ) {
      return this.createGltfVertexBufferLayouts(gpuKey);
    }

    // Extract attribute flags for other shaders
    const hasNormal = (gpuKey.vertexAttributes & 0x02) !== 0;
    const hasUV = (gpuKey.vertexAttributes & 0x04) !== 0;
    const hasColor = (gpuKey.vertexAttributes & 0x08) !== 0;
    const hasSkinning = (gpuKey.vertexAttributes & 0x10) !== 0;
    const hasEdgeRatio = (gpuKey.vertexAttributes & 0x20) !== 0;

    // Helper to push attribute descriptors
    const pushAttr = (
      arr: GPUVertexAttribute[],
      format: GPUVertexFormat,
      offset: number,
      shaderLocation: number,
    ) => {
      arr.push({ format, offset, shaderLocation });
    };

    // PMX format: position + normal + uv + skinIndex + skinWeight (+ edgeRatio)
    if (hasSkinning && hasNormal && hasUV) {
      const attributes: GPUVertexAttribute[] = [];
      let offset = 0;
      // position
      pushAttr(attributes, 'float32x3', offset, 0);
      offset += 12;
      // normal
      pushAttr(attributes, 'float32x3', offset, 1);
      offset += 12;
      // uv
      pushAttr(attributes, 'float32x2', offset, 2);
      offset += 8;
      // skinIndices
      pushAttr(attributes, 'float32x4', offset, 3);
      offset += 16;
      // skinWeights
      pushAttr(attributes, 'float32x4', offset, 4);
      offset += 16;
      // edgeRatio (optional)
      if (hasEdgeRatio) {
        pushAttr(attributes, 'float32', offset, 5);
        offset += 4;
      }
      // PMX with edgeRatio: 68 bytes, without: 64 bytes
      return [
        {
          arrayStride: offset,
          attributes,
        },
      ];
    }

    // Standard format: position + normal + uv
    if (hasNormal && hasUV) {
      return [
        {
          arrayStride: 32, // 8 floats * 4 bytes
          attributes: [
            { format: 'float32x3', offset: 0, shaderLocation: 0 }, // position
            { format: 'float32x3', offset: 12, shaderLocation: 1 }, // normal
            { format: 'float32x2', offset: 24, shaderLocation: 2 }, // uv
          ],
        },
      ];
    }

    // Colored format: position + color
    if (hasColor) {
      return [
        {
          arrayStride: 28, // 7 floats * 4 bytes
          attributes: [
            { format: 'float32x3', offset: 0, shaderLocation: 0 }, // position
            { format: 'float32x4', offset: 12, shaderLocation: 1 }, // color
          ],
        },
      ];
    }

    // Simple format: position only
    return [
      {
        arrayStride: 12, // 3 floats * 4 bytes
        attributes: [
          { format: 'float32x3', offset: 0, shaderLocation: 0 }, // position
        ],
      },
    ];
  }

  /**
   * Create GLTF vertex buffer layouts
   * GLTF format always includes all vertex attributes with fixed layout
   * Must match the vertex data packing order in AssetLoader.ts
   * (single definition in pipeline/vertexLayouts.ts, shared with pass-private pipelines)
   */
  private createGltfVertexBufferLayouts(gpuKey: GpuPipelineKey): GPUVertexBufferLayout[] {
    return [createGltfVertexBufferLayout()];
  }

  /**
   * Create color targets based on blend state
   */
  private createColorTargetsFromGpuKey(gpuKey: GpuPipelineKey): GPUColorTargetState[] {
    // Material pipelines render into the HDR scene-color target; only the tonemap pass
    // (pass-private pipeline) targets the swapchain format.
    // Replace (opaque) leaves blend undefined; the blend factors live in blendStates.ts.
    return [
      {
        format: this.context.getSceneColorFormat(),
        blend: gpuBlendStateFor(gpuKey.blendState),
        writeMask: GPUColorWrite.ALL,
      },
    ];
  }

  /**
   * Create depth stencil state based on GPU key
   */
  private createDepthStencilStateFromGpuKey(
    gpuKey: GpuPipelineKey,
  ): GPUDepthStencilState | undefined {
    if (!gpuKey.depthTest) {
      return undefined;
    }

    return {
      format: this.context.getDepthStencilFormat(),
      depthWriteEnabled: gpuKey.depthWrite,
      depthCompare: sceneDepthCompare(gpuKey.depthCompare),
      ...this.families.forShaderId(gpuKey.customShaderId)?.stencilState(gpuKey.stencil),
    };
  }

  /**
   * Create primitive state based on GPU key
   */
  private createPrimitiveStateFromGpuKey(gpuKey: GpuPipelineKey): GPUPrimitiveState {
    return {
      topology: gpuKey.topology,
      frontFace: gpuKey.customShaderId === 'pmx_material_shader' ? 'cw' : 'ccw',
      cullMode: gpuKey.cullMode,
    };
  }

  /**
   * Cache semantic pipeline
   */
  private cacheSemanticPipeline(semanticId: string, pipeline: GPURenderPipeline): void {
    if (this.semanticCache.size >= this.maxCacheSize) {
      this.evictLeastUsedSemanticPipeline();
    }

    this.semanticCache.set(semanticId, {
      pipeline,
      lastUsed: Date.now(),
      useCount: 1,
    });
  }

  /**
   * Cache GPU pipeline
   */
  private cacheGpuPipeline(gpuId: string, pipeline: GPURenderPipeline): void {
    if (this.gpuCache.size >= this.maxCacheSize) {
      this.evictLeastUsedGpuPipeline();
    }

    this.gpuCache.set(gpuId, {
      pipeline,
      lastUsed: Date.now(),
      useCount: 1,
    });
  }

  /**
   * Evict least recently used semantic pipeline
   */
  private evictLeastUsedSemanticPipeline(): void {
    let oldestTime = Date.now();
    let oldestId = '';

    for (const [id, entry] of this.semanticCache.entries()) {
      if (entry.lastUsed < oldestTime) {
        oldestTime = entry.lastUsed;
        oldestId = id;
      }
    }

    if (oldestId) {
      this.semanticCache.delete(oldestId);
    }
  }

  /**
   * Evict least recently used GPU pipeline
   */
  private evictLeastUsedGpuPipeline(): void {
    let oldestTime = Date.now();
    let oldestId = '';

    for (const [id, entry] of this.gpuCache.entries()) {
      if (entry.lastUsed < oldestTime) {
        oldestTime = entry.lastUsed;
        oldestId = id;
      }
    }

    if (oldestId) {
      this.gpuCache.delete(oldestId);
    }
  }
}
