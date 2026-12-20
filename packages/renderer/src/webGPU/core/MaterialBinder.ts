import { GLTFMaterial, type TextureUv } from '../../assets/GltfModel';
import { RenderData } from '../../frame/types';
import { FLOW_MATERIAL_FLOATS, type FlowMaterial, packFlowMaterial } from '../../material/flow';
import { ICON_MATERIAL_FLOATS, type IconMaterial, packIconMaterial } from '../../material/icon';
import {
  PROCEDURAL_MATERIAL_MAX_BYTES,
  proceduralMaterialLayout,
  type ProceduralMaterial,
  packProceduralMaterial,
} from '../../material/procedural';
import { WebGPUMaterialDescriptor } from '../../material/types';

import { assetRegistry } from './AssetRegistry';
import { BindGroupManager } from './BindGroupManager';
import { BufferManager } from './BufferManager';
import { ServiceTokens } from './decorators/DIContainer';
import { Inject, Injectable } from './decorators/inject';
import type { MaterialFamilies } from './materialFamily';
import { MaterialManager } from './MaterialManager';
import { dataKey } from './drawOwnership';
import { assetRoot, type OwnedKey, ownedKey, persistent, scoped } from './resourceGraph';
import { WebGPUResourceManager } from './ResourceManager';
import { packShaderParams, shaderParamsLayout } from './shaders/params';
import { ShaderManager } from './shaders/ShaderManager';
import { createEmptyShaderParamsBuffer } from './standardMaterialLayout';
import { TextureManager } from './TextureManager';
import { isCompressedTexture } from '../../assets/ktx2/types';
import { isRawTexture } from '../../assets/rawTexture';
import { BufferType } from './types';

// Bind groups shared by every draw with the same materialKey. Slot semantics follow the
// material family: regular = group2 textures + group3 material, glTF = group2 PBR material,
// PMX = group2 material + group3 animation.
export interface MaterialBindings {
  group2?: GPUBindGroup;
  group3?: GPUBindGroup;
  // Group 3 is the shading frame, which the pass drawing the material supplies
  shadingFrame?: boolean;
}

// What material resolution reads off a draw: the material and its identity key. A mesh
// RenderData and a ParticleBatch both carry it.
// What a material's bindings are built from: the material, its key, and the draw's owners its
// resources go with (drawOwnership.ts). A source without owners (a library effect's particle
// batch) leaves them to the renderer.
const FLOW_MATERIAL_LAYOUT_ID = 'flowMaterialBindGroupLayout';
const ICON_MATERIAL_LAYOUT_ID = 'iconMaterialBindGroupLayout';
const PROCEDURAL_MATERIAL_LAYOUT_ID = 'proceduralMaterialBindGroupLayout';

export type MaterialSource = Pick<RenderData, 'material' | 'materialKey'> &
  Partial<Pick<RenderData, 'entityId' | 'assetId'>>;

// struct GLTFPBRMaterial (core/gltf_types.wgsl): six vec4s
const GLTF_MATERIAL_FLOATS = 24;
const PLAIN_UV: TextureUv = { uvSet: 0, scale: [1, 1], offset: [0, 0] };

/**
 * Material Binder
 *
 * Resolves the material-tier bind groups for a renderable, cached by RenderData.materialKey
 * (see docs/renderer-frame-contract.md). Handles the regular and GLTF material families; PMX
 * materials come pre-built from PMXMaterialProcessor and are assembled by the draw executor.
 */
@Injectable(ServiceTokens.MATERIAL_BINDER)
export class MaterialBinder {
  @Inject(ServiceTokens.WEBGPU_DEVICE)
  private accessor device!: GPUDevice;

  @Inject(ServiceTokens.BUFFER_MANAGER)
  private accessor bufferManager!: BufferManager;

  @Inject(ServiceTokens.BIND_GROUP_MANAGER)
  private accessor bindGroupManager!: BindGroupManager;

  @Inject(ServiceTokens.TEXTURE_MANAGER)
  private accessor textureManager!: TextureManager;

  @Inject(ServiceTokens.MATERIAL_MANAGER)
  private accessor materialManager!: MaterialManager;

  @Inject(ServiceTokens.RESOURCE_MANAGER)
  private accessor resourceManager!: WebGPUResourceManager;

  @Inject(ServiceTokens.SHADER_MANAGER)
  private accessor shaderManager!: ShaderManager;

  @Inject(ServiceTokens.MATERIAL_FAMILIES)
  private accessor families!: MaterialFamilies;

  private readonly flowScratch = new Float32Array(FLOW_MATERIAL_FLOATS);
  private readonly iconScratch = new Float32Array(ICON_MATERIAL_FLOATS);
  private readonly proceduralScratch = new ArrayBuffer(PROCEDURAL_MATERIAL_MAX_BYTES);

  /**
   * Resolve the material bind groups for a non-PMX renderable (once per materialKey per frame).
   * Everything a material creates is created under its materialKey (resourceGraph.ts), so it
   * lives exactly as long as whoever the frame says holds that key.
   */
  ensureMaterialBindings(renderable: MaterialSource): MaterialBindings {
    if (renderable.material.materialType === 'gltf') {
      return { group2: this.ensureGLTFMaterialBindGroup(renderable) };
    }
    const family = this.families.of(renderable.material.materialType);
    if (family) {
      return { group2: family.bindMaterial(renderable) };
    }
    if (this.shaderManager.readsShadingFrame(renderable.material.customShaderId)) {
      return {
        group2: this.ensureRegularMaterialBindGroup(renderable) ?? undefined,
        shadingFrame: true,
      };
    }
    return {
      group2: this.ensureTextureBindGroup(renderable),
      group3: this.ensureRegularMaterialBindGroup(renderable) ?? undefined,
    };
  }

  /**
   * Get or create the GLTF PBR material bind group (group 2) and write its factor data
   */
  /**
   * Group 2 of a flow material (materials/FlowInstanced.wgsl): its uniforms, rewritten on every
   * resolve, and its three textures with a clamping and a repeating sampler.
   */
  ensureFlowMaterialBindGroup(
    source: Omit<MaterialSource, 'material'> & { material: FlowMaterial },
  ): GPUBindGroup {
    const { material } = source;
    const materialId = dataKey(source, source.materialKey);
    const buffer = this.bufferManager.createCustomBuffer(scoped(materialId, 'params'), {
      type: BufferType.UNIFORM,
      size: FLOW_MATERIAL_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(buffer, 0, packFlowMaterial(material, this.flowScratch));
    return this.bindGroupManager.ensureBindGroup(scoped(materialId, 'bind'), () => {
      const view = (id: string | undefined, fallback: string) =>
        this.textureManager.viewOf(this.resolveTexture(id, fallback, true));
      return {
        layout: this.flowMaterialLayout(),
        entries: [
          { binding: 0, resource: { buffer } },
          { binding: 1, resource: view(material.bodyTexture, 'gltf_default_white') },
          { binding: 2, resource: view(material.sweep.texture, 'gltf_default_black') },
          { binding: 3, resource: view(material.arrows.texture, 'gltf_default_black') },
          { binding: 4, resource: this.textureManager.getSampler('clamp') },
          { binding: 5, resource: this.textureManager.getSampler('linear') },
        ],
        label: `${materialId.key}/bind`,
      };
    });
  }

  flowMaterialLayout(): GPUBindGroupLayout {
    const fragment = GPUShaderStage.FRAGMENT;
    return this.bindGroupManager.safeGetBindGroupLayout(FLOW_MATERIAL_LAYOUT_ID, {
      entries: [
        { binding: 0, visibility: fragment, buffer: { type: 'uniform' } },
        ...[1, 2, 3].map((binding) => ({
          binding,
          visibility: fragment,
          texture: { sampleType: 'float' as const },
        })),
        { binding: 4, visibility: fragment, sampler: { type: 'filtering' } },
        { binding: 5, visibility: fragment, sampler: { type: 'filtering' } },
      ],
      label: 'Flow Material Bind Group Layout',
    });
  }

  /** Group 2 of an icon material (materials/IconInstanced.wgsl): its uniforms alone. */
  ensureIconMaterialBindGroup(
    source: Omit<MaterialSource, 'material'> & { material: IconMaterial },
  ): GPUBindGroup {
    const materialId = dataKey(source, source.materialKey);
    const buffer = this.bufferManager.createCustomBuffer(scoped(materialId, 'params'), {
      type: BufferType.UNIFORM,
      size: ICON_MATERIAL_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(buffer, 0, packIconMaterial(source.material, this.iconScratch));
    return this.bindGroupManager.ensureBindGroup(scoped(materialId, 'bind'), () => ({
      layout: this.iconMaterialLayout(),
      entries: [{ binding: 0, resource: { buffer } }],
      label: `${materialId.key}/bind`,
    }));
  }

  iconMaterialLayout(): GPUBindGroupLayout {
    return this.bindGroupManager.safeGetBindGroupLayout(ICON_MATERIAL_LAYOUT_ID, {
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
      label: 'Icon Material Bind Group Layout',
    });
  }

  ensureProceduralMaterialBindGroup(
    source: Omit<MaterialSource, 'material'> & { material: ProceduralMaterial },
  ): GPUBindGroup {
    const materialId = dataKey(source, source.materialKey);
    const buffer = this.bufferManager.createCustomBuffer(scoped(materialId, 'params'), {
      type: BufferType.UNIFORM,
      size: proceduralMaterialLayout(source.material.shape).byteSize,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(
      buffer,
      0,
      packProceduralMaterial(source.material, this.proceduralScratch),
      0,
      proceduralMaterialLayout(source.material.shape).byteSize,
    );
    return this.bindGroupManager.ensureBindGroup(scoped(materialId, 'bind'), () => ({
      layout: this.proceduralMaterialLayout(),
      entries: [{ binding: 0, resource: { buffer } }],
      label: `${materialId.key}/bind`,
    }));
  }

  proceduralMaterialLayout(): GPUBindGroupLayout {
    return this.bindGroupManager.safeGetBindGroupLayout(PROCEDURAL_MATERIAL_LAYOUT_ID, {
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
      label: 'Procedural Material Bind Group Layout',
    });
  }

  private ensureGLTFMaterialBindGroup(renderable: MaterialSource): GPUBindGroup {
    // Get GLTF PBR material bind group layout
    const gltfMaterialLayout = this.bindGroupManager.getBindGroupLayout(
      'gltfPbrMaterialBindGroupLayout',
    );
    if (!gltfMaterialLayout) {
      throw new Error('GLTF PBR material bind group layout not found');
    }

    // Create GLTF material bind group with PBR data and textures, cached by material identity
    const materialId = dataKey(renderable, renderable.materialKey);

    // Create material uniform buffer for GLTF PBR material
    const materialBuffer = this.bufferManager.createCustomBuffer(scoped(materialId, 'params'), {
      type: BufferType.UNIFORM,
      size: GLTF_MATERIAL_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    // Get GLTF material from renderable
    const gltfMaterial = renderable.material as GLTFMaterial;

    const gltfMaterialBindGroup = this.bindGroupManager.ensureBindGroup(
      scoped(materialId, 'bind'),
      () => {
        // Get textures from material properties, fallback to defaults if not found
        // Color-space classification per glTF 2.0: baseColor/emissive are sRGB, the rest are data
        const baseColorTexture = this.resolveTexture(
          gltfMaterial.baseColorTexture,
          'gltf_default_white',
          true,
        );
        const metallicRoughnessTexture = this.resolveTexture(
          gltfMaterial.metallicRoughnessTexture,
          'gltf_default_metallic_roughness',
        );
        const normalTexture = this.resolveTexture(
          gltfMaterial.normalTexture,
          'gltf_default_normal',
        );
        const occlusionTexture = this.resolveTexture(
          gltfMaterial.occlusionTexture,
          'gltf_default_occlusion',
        );
        const emissiveTexture = this.resolveTexture(
          gltfMaterial.emissiveTexture,
          'gltf_default_emissive',
          true,
        );

        const gltfSampler = this.textureManager.getSampler('linear');

        if (
          !baseColorTexture ||
          !metallicRoughnessTexture ||
          !normalTexture ||
          !occlusionTexture ||
          !emissiveTexture ||
          !gltfSampler
        ) {
          throw new Error('GLTF textures or samplers not found');
        }

        // Create GLTF material bind group
        return {
          layout: gltfMaterialLayout,
          entries: [
            // Material uniforms (binding 0)
            { binding: 0, resource: { buffer: materialBuffer } },
            // Base color texture (binding 1)
            { binding: 1, resource: this.textureManager.viewOf(baseColorTexture) },
            // Base color sampler (binding 2)
            { binding: 2, resource: gltfSampler },
            // Metallic roughness texture (binding 3)
            { binding: 3, resource: this.textureManager.viewOf(metallicRoughnessTexture) },
            // Metallic roughness sampler (binding 4)
            { binding: 4, resource: gltfSampler },
            // Normal texture (binding 5)
            { binding: 5, resource: this.textureManager.viewOf(normalTexture) },
            // Normal sampler (binding 6)
            { binding: 6, resource: gltfSampler },
            // Occlusion texture (binding 7)
            { binding: 7, resource: this.textureManager.viewOf(occlusionTexture) },
            // Occlusion sampler (binding 8)
            { binding: 8, resource: gltfSampler },
            // Emissive texture (binding 9)
            { binding: 9, resource: this.textureManager.viewOf(emissiveTexture) },
            // Emissive sampler (binding 10)
            { binding: 10, resource: gltfSampler },
          ],
          label: `${materialId.key}/bind`,
        };
      },
    );

    // Update material buffer with GLTF PBR material data from renderable
    const materialData = new Float32Array(GLTF_MATERIAL_FLOATS);
    let offset = 0;

    // base_color_factor (4 floats) - with fallback to default values
    const baseColorFactor = gltfMaterial.baseColorFactor || [1.0, 1.0, 1.0, 1.0];
    materialData[offset++] = baseColorFactor[0];
    materialData[offset++] = baseColorFactor[1];
    materialData[offset++] = baseColorFactor[2];
    materialData[offset++] = baseColorFactor[3];

    // metallic_factor (1 float) - with fallback to default
    materialData[offset++] = gltfMaterial.metallicFactor ?? 0.0;

    // roughness_factor (1 float) - with fallback to default
    materialData[offset++] = gltfMaterial.roughnessFactor ?? 0.5;

    // normal_scale (1 float) - with fallback to default
    materialData[offset++] = gltfMaterial.normalScale ?? 1.0;

    // occlusion_strength (1 float) - with fallback to default
    materialData[offset++] = gltfMaterial.occlusionStrength ?? 1.0;

    // emissive_factor (3 floats) - with fallback to default values
    const emissiveFactor = gltfMaterial.emissiveFactor || [0.0, 0.0, 0.0];
    materialData[offset++] = emissiveFactor[0];
    materialData[offset++] = emissiveFactor[1];
    materialData[offset++] = emissiveFactor[2];

    // alpha_cutoff (1 float) - with fallback to default
    materialData[offset++] = gltfMaterial.alphaCutoff ?? 0.5;

    // base_color_tiling, surface_tiling and uv_sets (3 vec4s)
    const { baseColorUv = PLAIN_UV, surfaceUv = PLAIN_UV } = gltfMaterial;
    for (const { scale, offset: shift } of [baseColorUv, surfaceUv]) {
      materialData.set([...scale, ...shift], offset);
      offset += 4;
    }
    materialData.set([baseColorUv.uvSet, surfaceUv.uvSet], offset);

    // Write material data to buffer
    this.device.queue.writeBuffer(materialBuffer, 0, materialData);

    return gltfMaterialBindGroup;
  }

  /**
   * Helper method to get GLTF texture with fallback to default. `srgb` marks COLOR content:
   * the texture is created as rgba8unorm-srgb so sampling decodes to linear light (alpha is
   * never decoded — density/mask alphas keep their raw values). Data textures (normals,
   * masks, ramps) stay raw. The GPU texture is cached by id and the first creation fixes the
   * format, so one image must not be used in both roles.
   *
   * The GPU copy of a registered texture is created under the texture's asset root: it lives
   * as long as the decoded image does in the AssetRegistry, and goes when that is evicted.
   */
  resolveTexture(
    textureId: string | undefined,
    defaultTextureId: string,
    srgb = false,
  ): GPUTexture {
    const format: GPUTextureFormat = srgb ? 'rgba8unorm-srgb' : 'rgba8unorm';
    if (textureId) {
      // A GPU texture's format is fixed when it is created, and the exported materials do assign
      // one image to a color slot on one material and a data slot on another (Typhoea's
      // cloth_06 _E map). So the GPU cache id carries the role while the decoded ImageData in
      // the AssetRegistry stays shared: one upload per role, each sampled as its slot means it.
      const gpuId = scoped(ownedKey(assetRoot(textureId)), srgb ? 'srgb' : 'raw');
      const cached = this.textureManager.getTexture(gpuId);
      if (cached) {
        return cached;
      }

      const textureData = assetRegistry.getAssetDescriptor(textureId)?.rawData;
      if (textureData && isCompressedTexture(textureData)) {
        return this.textureManager.createCompressedTexture(gpuId, textureData, srgb);
      }
      if (textureData && isRawTexture(textureData)) {
        return this.textureManager.createRawTexture(gpuId, textureData);
      }
      if (textureData instanceof ImageData) {
        return this.textureManager.createTexture(gpuId, {
          id: gpuId.id,
          width: textureData.width,
          height: textureData.height,
          format,
          usage:
            GPUTextureUsage.TEXTURE_BINDING |
            GPUTextureUsage.COPY_DST |
            GPUTextureUsage.RENDER_ATTACHMENT,
          initialData: textureData,
        });
      }

      console.warn(
        `Texture ${textureId} not found in AssetRegistry or TextureManager, using default ${defaultTextureId}`,
      );
    }

    const defaultTexture = this.textureManager.getTexture(defaultTextureId);
    if (!defaultTexture) {
      throw new Error(`Default texture ${defaultTextureId} not found`);
    }

    return defaultTexture;
  }

  /**
   * Get or create the texture bind group (group 2) for a regular material
   */
  private ensureTextureBindGroup(renderable: MaterialSource): GPUBindGroup {
    const regularMaterial = renderable.material as WebGPUMaterialDescriptor;
    const textureId = regularMaterial.albedoTextureId || regularMaterial.albedoTexture;

    // Create texture bind group
    const bindGroupId = textureId
      ? scoped(ownedKey(assetRoot(textureId)), 'textureBindGroup')
      : persistent('default_textureBindGroup');
    return this.bindGroupManager.ensureBindGroup(bindGroupId, () => {
      // Always provide a texture bind group for regular materials, even if no specific texture.
      // A named texture is any image registered with the AssetRegistry, uploaded on first use.
      const texture = this.resolveTexture(textureId, 'default_white_texture');

      // Get sampler and bind group layout
      const sampler = this.textureManager.getSampler('linear');
      const textureBindGroupLayout =
        this.bindGroupManager.getBindGroupLayout('textureBindGroupLayout');
      if (!textureBindGroupLayout) {
        throw new Error('Texture bind group layout not found');
      }
      return {
        layout: textureBindGroupLayout,
        entries: [
          { binding: 0, resource: this.textureManager.viewOf(texture) },
          { binding: 1, resource: sampler },
        ],
        label: typeof bindGroupId === 'string' ? bindGroupId : bindGroupId.id,
      };
    });
  }

  /**
   * Get or create the material bind group (group 3) for a regular material
   */
  private ensureRegularMaterialBindGroup(renderable: MaterialSource): GPUBindGroup | null {
    const regularMaterial = renderable.material as WebGPUMaterialDescriptor;

    // Regular material handling - always provide a material bind group
    if (!regularMaterial.albedo) {
      // Use default material bind group
      const materialBindGroup = this.resourceManager.getBindGroupResource('materialBindGroup');
      return materialBindGroup ? materialBindGroup.bindGroup : null;
    }

    const materialBindGroupLayout =
      this.bindGroupManager.getBindGroupLayout('materialBindGroupLayout');
    if (!materialBindGroupLayout) {
      throw new Error('Material bind group layout not found');
    }

    // Create or get material bind group using the material identity computed at extract time
    return (
      this.materialManager.createMaterialBindGroup(
        dataKey(renderable, renderable.materialKey),
        regularMaterial,
        materialBindGroupLayout,
        this.ensureShaderParamsBuffer(dataKey(renderable, renderable.materialKey), regularMaterial),
      ) ?? null
    );
  }

  /**
   * The params block of group 3, packed from the shader module's `runtimeParams` declaration
   * with the material's `shaderParams` on top. Written on every resolve — once per materialKey
   * per frame — so editing a material's params takes effect on the next frame; the buffer
   * itself is cached by label, so nothing is reallocated.
   */
  private ensureShaderParamsBuffer(
    materialKey: OwnedKey,
    material: WebGPUMaterialDescriptor,
  ): GPUBuffer {
    const declared = this.shaderManager.getRuntimeParams(material.customShaderId);
    if (!declared) {
      return createEmptyShaderParamsBuffer(this.bufferManager);
    }

    const layout = shaderParamsLayout(declared);
    const buffer = this.bufferManager.createCustomBuffer(scoped(materialKey, 'shader_params'), {
      type: BufferType.UNIFORM,
      size: layout.byteSize,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(buffer, 0, packShaderParams(layout, material.shaderParams));

    return buffer;
  }
}
