import {
  FrameData,
  InstanceBatch,
  InstanceRecords,
  MESH_INSTANCE_FLOATS,
} from '../../../frame/types';
import { proceduralShaderId } from '../../../material/procedural';
import { materialFaceCulling } from '../../../material/types';
import { BindGroupManager } from '../../core/BindGroupManager';
import { BufferManager } from '../../core/BufferManager';
import { Inject, ServiceTokens } from '../../core/decorators';
import { batchKey, drawGeometryId } from '../../core/drawOwnership';
import { GeometryManager } from '../../core/GeometryManager';
import { MaterialBinder } from '../../core/MaterialBinder';
import { MVPUniformManager } from '../../core/MVPUniformManager';
import { RenderPipelineCache, RenderPipelineRequest } from '../../core/pipeline/PipelineCache';
import {
  createGltfVertexBufferLayout,
  createMeshInstanceBufferLayout,
} from '../../core/pipeline/vertexLayouts';
import { persistent, scoped } from '../../core/resourceGraph';
import {
  FLOW_INSTANCED_SHADER_ID,
  GLTF_INSTANCED_SHADER_ID,
  ICON_INSTANCED_SHADER_ID,
} from '../../core/shaders/create';
import { ShaderManager } from '../../core/shaders/ShaderManager';
import {
  DEFAULT_CUBE_TEXTURE_ID,
  DEFAULT_VOLUME_TEXTURE_ID,
  TextureManager,
} from '../../core/TextureManager';
import { BufferType } from '../../core/types';
import { WebGPUContext } from '../../core/WebGPUContext';
import { InstanceDrawItem, isBlended } from '../frame/DrawListBuilder';
import { cullViewDraw } from '../compute/cull/InstanceCullStage';
import { growCapacity, INDIRECT_DRAW_BYTES, instanceStreamBuffers } from './instanceStream';
import {
  IRRADIANCE_VOLUME_FLOATS,
  packIrradianceVolume,
  packSurroundings,
  SURROUNDINGS_FLOATS,
} from './surroundings';
import { getOrCreateShadingFrameBindGroupLayout } from '../../core/shadingResources';
import { sceneDepthCompare } from '../../../frame/sceneDepth';

const TRANSFORM_LAYOUT_ID = 'instanceTransformBindGroupLayout';
export const GLTF_MATERIAL_LAYOUT_ID = 'gltfPbrMaterialBindGroupLayout';
// materials/GltfInstanced.wgsl InstanceBatchUniforms, then core/procedural_types.wgsl's precipitation
const BATCH_UNIFORM_FLOATS = 40;

/**
 * Instance Stage
 *
 * Draws FrameData.instances: one instanced draw per batch, after the opaque walk, in the same
 * pass, the solid glTF-material batches first, then the blended ones testing depth without
 * writing it: glTF materials that blend, flow and icon materials, then ghosts. Buffer 0 is the batch's glTF primitive, buffer 1 its
 * instance records; group 1 the world-space camera and the batch's uniforms, atlas, vertex
 * animation texture and surroundings, group 2
 * the material as MaterialBinder builds it for a single draw, group 3 (glTF materials) the
 * shading frame globals their scene lighting reads. The pipelines are the stage's own: an instance
 * buffer is what the semantic mesh key cannot express.
 *
 * A batch's instance buffer and group 1 are created under its batchKey, held by its entity
 * (drawOwnership.batchKey); its geometry and material are the asset's, as a mesh draw's are.
 */
export class InstanceStage {
  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.WEBGPU_CONTEXT) private accessor context!: WebGPUContext;
  @Inject(ServiceTokens.SHADER_MANAGER) private accessor shaderManager!: ShaderManager;
  @Inject(ServiceTokens.BIND_GROUP_MANAGER) private accessor bindGroupManager!: BindGroupManager;
  @Inject(ServiceTokens.BUFFER_MANAGER) private accessor bufferManager!: BufferManager;
  @Inject(ServiceTokens.GEOMETRY_MANAGER) private accessor geometryManager!: GeometryManager;
  @Inject(ServiceTokens.MATERIAL_BINDER) private accessor materialBinder!: MaterialBinder;
  @Inject(ServiceTokens.TEXTURE_MANAGER) private accessor textureManager!: TextureManager;
  @Inject(ServiceTokens.MVP_UNIFORM_MANAGER) private accessor mvpUniformManager!: MVPUniformManager;

  private readonly pipelines = new RenderPipelineCache(() => this.device);
  private readonly batchUniformData = new Float32Array(BATCH_UNIFORM_FLOATS);
  private readonly surroundingsData = new Float32Array(SURROUNDINGS_FLOATS);
  private readonly irradianceData = new Float32Array(IRRADIANCE_VOLUME_FLOATS);
  // An indirect indexed draw's index count, and its first index, base vertex and first instance
  private readonly indirectHead = new Uint32Array(1);
  private readonly indirectTail = new Uint32Array(3);
  // The static records each instance buffer holds. Keyed by the buffer, so a buffer the batch
  // outgrew or released takes its entry with it and its successor uploads afresh
  private readonly resident = new WeakMap<GPUBuffer, Float32Array>();

  /** The pipeline, geometry and material of a batch that does not draw yet. */
  async preload(item: InstanceDrawItem): Promise<void> {
    this.geometryOf(item.batch);
    this.materialOf(item.batch);
    await this.pipelines.compile(this.pipelineRequest(item));
  }

  /** Resolve the item's pipeline, geometry, material and group 1, and upload its instances. */
  prepare(item: InstanceDrawItem, frameData: FrameData): GPUBindGroup {
    item.pipeline = this.pipelines.get(this.pipelineRequest(item));
    item.geometry = this.geometryOf(item.batch);
    const { records } = item.batch;
    item.instanceOffset = 0;
    item.instanceBuffer =
      records.kind === 'stream'
        ? this.streamInstances(item, records)
        : records.kind === 'culled'
          ? this.culledInstances(item, records)
          : this.uploadInstances(item.batch, records);
    item.transform = this.updateTransformBindGroup(item.batch, frameData);
    return this.materialOf(item.batch);
  }

  /**
   * The geometry and this frame's instance buffer of a batch the scene shadow casts, a pass that
   * draws it ahead of the forward pass: CPU records upload as in `prepare`; a cull set's batch
   * draws indirectly what the light's cull kept.
   */
  casterBuffers(
    batch: InstanceBatch & {
      records: Extract<InstanceRecords, { kind: 'upload' | 'static' | 'culled' }>;
    },
  ): {
    geometry: ReturnType<InstanceStage['geometryOf']>;
    instances: GPUBuffer;
    instanceOffset?: number;
    indirect?: { buffer: GPUBuffer; offset: number };
  } {
    const geometry = this.geometryOf(batch);
    const { records } = batch;
    if (records.kind !== 'culled') {
      return { geometry, instances: this.uploadInstances(batch, records) };
    }
    const view = cullViewDraw(this.bufferManager, records.set, records.draw, 'shadow');
    return {
      geometry,
      instances: view.records,
      instanceOffset: view.recordsOffset,
      indirect: { buffer: view.args, offset: view.argsOffset },
    };
  }

  /**
   * Encode the prepared batches in list order, binding a material only when it changes. Sets
   * every group from 1 on and both vertex buffers: the caller's cached state is invalid after.
   */
  encode(
    renderPass: GPURenderPassEncoder,
    items: InstanceDrawItem[],
    materials: Map<string, GPUBindGroup>,
    frameGroup: GPUBindGroup,
  ): void {
    if (items.length > 0) renderPass.setBindGroup(3, frameGroup);
    let pipelineKey: string | undefined;
    let materialKey: string | undefined;
    for (const item of items) {
      const { records } = item.batch;
      if ((records.kind === 'upload' || records.kind === 'static') && records.count === 0) continue;
      if (item.pipelineKey !== pipelineKey) {
        renderPass.setPipeline(item.pipeline!);
        pipelineKey = item.pipelineKey;
      }
      if (item.batch.materialKey !== materialKey) {
        renderPass.setBindGroup(2, materials.get(item.batch.materialKey)!);
        materialKey = item.batch.materialKey;
      }
      const geometry = item.geometry!;
      renderPass.setBindGroup(1, item.transform!);
      renderPass.setVertexBuffer(0, geometry.vertexBuffer);
      renderPass.setVertexBuffer(1, item.instanceBuffer!, item.instanceOffset);
      renderPass.setIndexBuffer(geometry.indexBuffer, geometry.indexFormat);
      if (records.kind === 'upload' || records.kind === 'static') {
        renderPass.drawIndexed(geometry.indexCount, records.count);
      } else {
        renderPass.drawIndexedIndirect(item.indirect!.buffer, item.indirect!.offset);
      }
    }
  }

  private materialOf(batch: InstanceBatch): GPUBindGroup {
    const { material } = batch;
    switch (material.materialType) {
      case 'flow':
        return this.materialBinder.ensureFlowMaterialBindGroup({ ...batch, material });
      case 'icon':
        return this.materialBinder.ensureIconMaterialBindGroup({ ...batch, material });
      case 'procedural':
        return this.materialBinder.ensureProceduralMaterialBindGroup({ ...batch, material });
      default:
        return this.materialBinder.ensureMaterialBindings({ ...batch, material }).group2!;
    }
  }

  private geometryOf(batch: InstanceBatch) {
    return this.geometryManager.createGeometryFromData(drawGeometryId(batch), {
      geometryData: batch.geometryData,
    });
  }

  /**
   * Upload this frame's records, or static records the buffer does not hold yet: all of their
   * data, of which a static batch draws the first `count`. The buffer grows geometrically and is
   * never shrunk: a batch's count follows what the scene holds, and reallocating at every new
   * peak would churn memory.
   */
  private uploadInstances(
    batch: InstanceBatch,
    records: Extract<InstanceRecords, { kind: 'upload' | 'static' }>,
  ): GPUBuffer {
    const count =
      records.kind === 'static' ? records.data.length / MESH_INSTANCE_FLOATS : records.count;
    const buffer = this.bufferManager.sizedBuffer(scoped(batchKey(batch), 'instances'), {
      type: BufferType.VERTEX,
      size: growCapacity(count) * MESH_INSTANCE_FLOATS * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    if (records.kind === 'static') {
      if (this.resident.get(buffer) === records.data) return buffer;
      this.resident.set(buffer, records.data);
    } else {
      this.resident.delete(buffer);
    }
    if (count > 0) {
      this.device.queue.writeBuffer(
        buffer,
        0,
        records.data.buffer,
        records.data.byteOffset,
        count * MESH_INSTANCE_FLOATS * 4,
      );
    }
    return buffer;
  }

  // A stream's records are the compute stage's; its indirect draw takes the instance count the
  // GPU wrote, the rest of the draw is the batch's geometry
  private streamInstances(
    item: InstanceDrawItem,
    records: Extract<InstanceRecords, { kind: 'stream' }>,
  ): GPUBuffer {
    const buffers = instanceStreamBuffers(this.bufferManager, records.stream);
    const geometry = item.geometry!;
    const offset = records.draw * INDIRECT_DRAW_BYTES;
    this.indirectHead[0] = geometry.indexCount;
    this.device.queue.writeBuffer(buffers.args, offset, this.indirectHead);
    this.device.queue.writeBuffer(buffers.args, offset + 8, this.indirectTail);
    item.indirect = { buffer: buffers.args, offset };
    return buffers.records;
  }

  // A cull set's batch draws what the camera's cull kept of its range (InstanceCullStage)
  private culledInstances(
    item: InstanceDrawItem,
    records: Extract<InstanceRecords, { kind: 'culled' }>,
  ): GPUBuffer {
    const view = cullViewDraw(this.bufferManager, records.set, records.draw, 'camera');
    item.indirect = { buffer: view.args, offset: view.argsOffset };
    item.instanceOffset = view.recordsOffset;
    return view.records;
  }

  private updateTransformBindGroup(batch: InstanceBatch, frameData: FrameData): GPUBindGroup {
    const uniforms = this.bufferManager.createCustomBuffer(scoped(batchKey(batch), 'uniforms'), {
      type: BufferType.UNIFORM,
      size: BATCH_UNIFORM_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const data = this.batchUniformData;
    data[0] = batch.atlas?.columns ?? 1;
    data[1] = batch.atlas?.rows ?? 1;
    data[2] = batch.atlas ? 1 : 0;
    data[3] = batch.vat ? 1 : 0;
    data.set(batch.ghost ?? [0, 0, 0, 0], 4);
    data.set([batch.carrySpeed ?? 0, batch.carrySpeed === undefined ? 0 : 1, 0, 0], 8);
    const { emission } = batch;
    data.set(
      emission
        ? [1, emission.uvSet, emission.albedo ? 1 : 0, emission.ignoreExposure ? 1 : 0]
        : [0, 0, 0, 0],
      12,
    );
    data.set(emission?.green ?? [0, 0, 0], 16);
    data[19] = emission?.falloff ?? 0;
    data.set(emission?.blue ?? [0, 0, 0], 20);
    const { position, target } = frameData.scene.camera;
    data[24] = batch.cameraClearance ?? 0;
    data[25] = Math.hypot(
      target[0] - position[0],
      target[1] - position[1],
      target[2] - position[2],
    );
    data[26] = batch.tinted ? 1 : 0;
    const { precipitation } = batch;
    data.set(
      precipitation
        ? [precipitation.box, precipitation.fall, precipitation.sway, precipitation.spin]
        : [0, 0, 0, 0],
      28,
    );
    data.set(
      precipitation
        ? [
            precipitation.wind[0],
            precipitation.wind[1],
            precipitation.wind[2],
            precipitation.ground?.linger ?? 0,
          ]
        : [0, 0, 0, 0],
      32,
    );
    data.set([precipitation?.ground?.y ?? 0, 0, 0, 0], 36);
    this.device.queue.writeBuffer(uniforms, 0, data);

    const atlas = this.materialBinder.resolveTexture(
      batch.atlas?.texture,
      'gltf_default_white',
      true,
    );
    const vat = this.materialBinder.resolveTexture(batch.vat, 'gltf_default_white');
    const reflection = this.materialBinder.resolveTexture(
      batch.surroundings?.reflection,
      DEFAULT_CUBE_TEXTURE_ID,
    );
    const irradiance = this.materialBinder.resolveTexture(
      batch.irradiance?.texture,
      DEFAULT_VOLUME_TEXTURE_ID,
    );
    const id = scoped(batchKey(batch), 'group1');
    return this.bindGroupManager.createBindGroup(id, {
      layout: this.transformLayout(),
      entries: [
        {
          binding: 0,
          resource: { buffer: this.mvpUniformManager.updateWorldSpaceUniforms(frameData) },
        },
        { binding: 1, resource: { buffer: uniforms } },
        { binding: 2, resource: this.textureManager.viewOf(atlas) },
        { binding: 3, resource: this.textureManager.getSampler('linear') },
        { binding: 4, resource: this.textureManager.viewOf(vat) },
        { binding: 5, resource: { buffer: this.surroundingsBuffer(batch) } },
        { binding: 6, resource: this.textureManager.viewOf(reflection, 'cube') },
        { binding: 7, resource: this.textureManager.getSampler('linear') },
        { binding: 8, resource: { buffer: this.irradianceBuffer(batch) } },
        { binding: 9, resource: this.textureManager.viewOf(irradiance, '3d') },
      ],
      label: id.id,
    });
  }

  // The batches without surroundings share one empty block
  private surroundingsBuffer(batch: InstanceBatch): GPUBuffer {
    const { surroundings } = batch;
    const buffer = this.bufferManager.createCustomBuffer(
      surroundings ? scoped(batchKey(batch), 'surroundings') : persistent('no_surroundings'),
      {
        type: BufferType.UNIFORM,
        size: SURROUNDINGS_FLOATS * 4,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      },
    );
    if (surroundings) {
      packSurroundings(this.surroundingsData, surroundings);
      this.device.queue.writeBuffer(buffer, 0, this.surroundingsData);
    }
    return buffer;
  }

  private irradianceBuffer(batch: InstanceBatch): GPUBuffer {
    const { irradiance } = batch;
    const buffer = this.bufferManager.createCustomBuffer(
      irradiance ? scoped(batchKey(batch), 'irradiance') : persistent('no_irradiance_volume'),
      {
        type: BufferType.UNIFORM,
        size: IRRADIANCE_VOLUME_FLOATS * 4,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      },
    );
    if (irradiance) {
      packIrradianceVolume(this.irradianceData, irradiance);
      this.device.queue.writeBuffer(buffer, 0, this.irradianceData);
    }
    return buffer;
  }

  private transformLayout(): GPUBindGroupLayout {
    const visibility = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    return this.bindGroupManager.safeGetBindGroupLayout(TRANSFORM_LAYOUT_ID, {
      entries: [
        { binding: 0, visibility, buffer: { type: 'uniform' } },
        { binding: 1, visibility, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        {
          binding: 4,
          visibility: GPUShaderStage.VERTEX,
          texture: { sampleType: 'unfilterable-float' },
        },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        {
          binding: 6,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float', viewDimension: 'cube' },
        },
        { binding: 7, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 8, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        {
          binding: 9,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float', viewDimension: '3d' },
        },
      ],
      label: 'Instance Transform Bind Group Layout',
    });
  }

  private pipelineRequest(item: InstanceDrawItem): RenderPipelineRequest {
    return { key: item.pipelineKey, describe: () => this.describePipeline(item.batch) };
  }

  private describePipeline(batch: InstanceBatch): GPURenderPipelineDescriptor {
    const timeLayout = this.bindGroupManager.getBindGroupLayout('timeBindGroupLayout');
    const { material } = batch;
    const family = material.materialType;
    const lit = family === 'gltf' || family === 'procedural';
    const blended = isBlended(batch);
    const materialLayout =
      family === 'flow'
        ? this.materialBinder.flowMaterialLayout()
        : family === 'icon'
          ? this.materialBinder.iconMaterialLayout()
          : family === 'procedural'
            ? this.materialBinder.proceduralMaterialLayout()
            : this.bindGroupManager.getBindGroupLayout(GLTF_MATERIAL_LAYOUT_ID);
    if (!timeLayout || !materialLayout) {
      throw new Error('Bind group layouts of the instanced pipeline not found');
    }
    const groups = [timeLayout, this.transformLayout(), materialLayout];
    if (lit) groups.push(getOrCreateShadingFrameBindGroupLayout(this.bindGroupManager));
    const shaderModule = this.shaderManager.getShaderModule(
      material.materialType === 'procedural'
        ? proceduralShaderId(material.shape)
        : family === 'flow'
          ? FLOW_INSTANCED_SHADER_ID
          : family === 'icon'
            ? ICON_INSTANCED_SHADER_ID
            : GLTF_INSTANCED_SHADER_ID,
    );
    const culling = materialFaceCulling(material);
    const label = `instance_pipeline_${material.materialType === 'procedural' ? `procedural_${material.shape}` : family}${batch.ghost ? '_ghost' : blended ? '_blend' : ''}_${culling}`;
    return {
      label,
      layout: this.device.createPipelineLayout({
        label: `${label}_layout`,
        bindGroupLayouts: groups,
      }),
      vertex: {
        module: shaderModule,
        entryPoint: 'vs_main',
        buffers: [createGltfVertexBufferLayout(), createMeshInstanceBufferLayout()],
      },
      fragment: {
        module: shaderModule,
        entryPoint: 'fs_main',
        targets: [
          {
            format: this.context.getSceneColorFormat(),
            writeMask: GPUColorWrite.ALL,
            blend: blended
              ? {
                  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
                  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
                }
              : undefined,
          },
        ],
      },
      primitive: { topology: 'triangle-list', cullMode: culling, frontFace: 'ccw' },
      depthStencil: {
        format: this.context.getDepthStencilFormat(),
        depthWriteEnabled: !blended,
        // A ghost may lie exactly over a drawn instance of the same mesh (a highlight): equal
        // depth must pass
        depthCompare: sceneDepthCompare(batch.ghost ? 'less-equal' : 'less'),
      },
    };
  }
}
