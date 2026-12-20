import { mat4 } from 'gl-matrix';
import {
  FrameData,
  PARTICLE_INSTANCE_FLOATS,
  ParticleBatch,
  ParticleRenderMode,
} from '../../frame/types';
import { BindGroupManager } from './BindGroupManager';
import { BufferManager } from './BufferManager';
import { ServiceTokens } from './decorators/DIContainer';
import { Inject, Injectable } from './decorators/inject';
import { GeometryManager } from './GeometryManager';
import { MVPUniformManager } from './MVPUniformManager';
import { particleShape } from './pipeline/particlePipeline';
import { batchKey } from './drawOwnership';
import { ownedKey, scoped, persistent } from './resourceGraph';
import { BufferType } from './types';
import { GeometryCacheItem } from './types/geometry';

export const PARTICLE_TRANSFORM_BIND_GROUP_LAYOUT_ID = 'particleTransformBindGroupLayout';

// core/particle_instance.wgsl ParticleBatchUniforms: mat4 + four vec4
const BATCH_UNIFORM_FLOATS = 32;

// Shader-side codes of ParticleBatchUniforms.pivot_mode.w / flip_alignment.w
// (core/particle_expand.wgsl PARTICLE_MODE_* / PARTICLE_ALIGN_*)
const MODE_CODE: Record<ParticleRenderMode, number> = {
  billboard: 0,
  stretched: 1,
  horizontal: 2,
  vertical: 3,
  mesh: 4,
  trail: 5,
};
const ALIGNMENT_CODE: Record<ParticleBatch['alignment'], number> = {
  view: 0,
  world: 1,
  local: 2,
  facing: 3,
  velocity: 4,
};

/**
 * Particle Buffer Manager
 *
 * The GPU side of FrameData.particles, keyed per docs/renderer-frame-contract.md: the instance
 * buffer and the group-1 bind group of a batch by its `batchKey`, the shape geometry by its
 * geometry id (the shared unit quad, or the batch's `meshGeometryId`). Every resource here is
 * rewritten each frame from the batch, so a key's data may change freely between frames;
 * within a frame, batchKey must be unique (last write wins, as for uniformKey). A batch's
 * resources are created under its batchKey, which the frame declares held by the batch's
 * entity (resourceGraph.ts): they go when the effect does.
 */
@Injectable(ServiceTokens.PARTICLE_BUFFER_MANAGER)
export class ParticleBufferManager {
  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.BUFFER_MANAGER) private accessor bufferManager!: BufferManager;
  @Inject(ServiceTokens.BIND_GROUP_MANAGER) private accessor bindGroupManager!: BindGroupManager;
  @Inject(ServiceTokens.GEOMETRY_MANAGER) private accessor geometryManager!: GeometryManager;
  @Inject(ServiceTokens.MVP_UNIFORM_MANAGER) private accessor mvpUniformManager!: MVPUniformManager;

  private readonly batchUniformData = new Float32Array(BATCH_UNIFORM_FLOATS);

  /**
   * Group 1 of every particle pipeline: binding 0 is the world-space camera MVP (the mesh
   * draws' MVP struct with an identity model), binding 4 the batch uniforms. Bindings 1-3 —
   * joint palette and morph data in the mesh layout — have no particle counterpart.
   */
  getTransformBindGroupLayout(): GPUBindGroupLayout {
    return (
      this.bindGroupManager.getBindGroupLayout(PARTICLE_TRANSFORM_BIND_GROUP_LAYOUT_ID) ??
      this.bindGroupManager.createBindGroupLayout(
        persistent(PARTICLE_TRANSFORM_BIND_GROUP_LAYOUT_ID),
        {
          entries: [
            {
              binding: 0,
              visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
              buffer: { type: 'uniform' },
            },
            {
              binding: 4,
              visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
              buffer: { type: 'uniform' },
            },
          ],
          label: 'Particle Transform Bind Group Layout',
        },
      )
    );
  }

  /** The per-vertex shape of a batch (buffer 0 and the index buffer). */
  getShape(batch: ParticleBatch): GeometryCacheItem {
    const { geometryId, data } = particleShape(batch);
    // A shape is the unit quad or an effect's mesh, shared by every instance of every effect
    return this.geometryManager.createGeometryFromData(scoped(ownedKey(geometryId)), {
      geometryData: data,
    });
  }

  /**
   * Upload this frame's instance records. The buffer grows geometrically and is never shrunk:
   * a batch's live count rises and falls through an effect's life, and reallocating on every
   * peak would churn GPU memory for nothing.
   */
  uploadInstances(batch: ParticleBatch): GPUBuffer {
    const id = scoped(batchKey(batch), 'instances');
    const bytes = batch.count * PARTICLE_INSTANCE_FLOATS * 4;
    let buffer = this.bufferManager.getBuffer(id);
    if (!buffer || buffer.size < bytes) {
      if (buffer) this.bufferManager.retireBuffer(id);
      const capacity = Math.max(64, nextPowerOfTwo(batch.count));
      buffer = this.bufferManager.createCustomBuffer(id, {
        type: BufferType.VERTEX,
        size: capacity * PARTICLE_INSTANCE_FLOATS * 4,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    this.device.queue.writeBuffer(
      buffer,
      0,
      batch.instances.buffer,
      batch.instances.byteOffset,
      bytes,
    );
    return buffer;
  }

  /** Write the batch uniforms and return the batch's group-1 bind group. */
  updateTransformBindGroup(batch: ParticleBatch, frameData: FrameData): GPUBindGroup {
    const uniforms = this.bufferManager.createCustomBuffer(scoped(batchKey(batch), 'uniforms'), {
      type: BufferType.UNIFORM,
      size: BATCH_UNIFORM_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(uniforms, 0, packBatchUniforms(batch, this.batchUniformData));

    const id = scoped(batchKey(batch), 'group1');
    return this.bindGroupManager.createBindGroup(id, {
      layout: this.getTransformBindGroupLayout(),
      entries: [
        {
          binding: 0,
          resource: { buffer: this.mvpUniformManager.updateWorldSpaceUniforms(frameData) },
        },
        { binding: 4, resource: { buffer: uniforms } },
      ],
      label: id.id,
    });
  }
}

/** ParticleBatchUniforms (core/particle_instance.wgsl) of one batch. */
export function packBatchUniforms(batch: ParticleBatch, out: Float32Array): Float32Array {
  out.set(batch.worldMatrix ?? mat4.create(), 0);
  out.set(batch.pivot, 16);
  out[19] = MODE_CODE[batch.mode];
  out.set(batch.flip, 20);
  out[23] = ALIGNMENT_CODE[batch.alignment];
  out[24] = batch.lengthScale;
  out[25] = batch.velocityScale;
  out[26] = batch.sheetTiles[0];
  out[27] = batch.sheetTiles[1];
  out[28] = batch.screenSize?.[0] ?? 0;
  out[29] = batch.screenSize?.[1] ?? 0;
  out[30] = batch.screenSize ? 1 : 0;
  out[31] = 0;
  return out;
}

function nextPowerOfTwo(n: number): number {
  return 2 ** Math.ceil(Math.log2(Math.max(1, n)));
}
