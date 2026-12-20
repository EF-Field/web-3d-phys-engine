import type { ClothJob, ClothPalette } from '../../../../frame/types';
import { BindGroupManager } from '../../../core/BindGroupManager';
import { BufferManager } from '../../../core/BufferManager';
import { Inject, ServiceTokens } from '../../../core/decorators';
import { dataKey, instanceKey } from '../../../core/drawOwnership';
import { MVPUniformManager } from '../../../core/MVPUniformManager';
import { ComputePipelineCache, ComputePipelineRequest } from '../../../core/pipeline/PipelineCache';
import { type OwnedKey, scoped } from '../../../core/resourceGraph';
import { CLOTH_SIMULATE_SHADER, PALETTE_PATCH_SHADER } from '../../../core/shaders/create';
import { ShaderManager } from '../../../core/shaders/ShaderManager';
import { BufferType } from '../../../core/types';
import type { ComputeFrame, ComputeJobs, ComputeStage } from '../ComputeStage';
import {
  CLOTH_PATCH_WORKGROUP,
  COLLIDER_BYTES,
  MATRIX_BYTES,
  PATCH_STEP_BYTES,
  STATE_BYTES,
  STEP_BYTES,
  clothPatchCount,
  packClothColliders,
  packClothPatches,
  packClothRig,
  packClothStep,
} from './clothLayout';

/** What a character's simulation owns: its state, its frame inputs, its simulated matrices. */
export const clothOwner = (job: ClothJob): OwnedKey => instanceKey(job, `cloth_${job.entityId}`);

interface ClothDispatch {
  simulate: GPUBindGroup;
  patches: { bindGroup: GPUBindGroup; workgroups: number }[];
}

/**
 * Steps the frame's bone cloth (shaders/compute/cloth_simulate.wgsl, palette_patch.wgsl), one workgroup per character, then
 * writes the simulated joints into their skins' palettes, which every pass then skins with.
 *
 * Resources: the rig's tables belong to the model asset; the simulation state, the frame's
 * inputs and the simulated matrices to the character entity; a palette's patch list to the
 * asset, its bind group to the palette's skin key.
 */
export class ClothStage implements ComputeStage {
  private readonly pipelines = new ComputePipelineCache(() => this.device);
  private simulateLayout?: GPUBindGroupLayout;
  private patchLayout?: GPUBindGroupLayout;
  // The frame's work, rebuilt by every prepare
  private readonly dispatches: ClothDispatch[] = [];
  private readonly stepData = new ArrayBuffer(STEP_BYTES);
  private colliderData = new ArrayBuffer(COLLIDER_BYTES);

  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.BUFFER_MANAGER) private accessor bufferManager!: BufferManager;
  @Inject(ServiceTokens.BIND_GROUP_MANAGER) private accessor bindGroupManager!: BindGroupManager;
  @Inject(ServiceTokens.MVP_UNIFORM_MANAGER) private accessor mvpUniformManager!: MVPUniformManager;
  @Inject(ServiceTokens.SHADER_MANAGER) private accessor shaderManager!: ShaderManager;

  async preload(frame: ComputeFrame): Promise<void> {
    await Promise.all([
      this.pipelines.compile(this.simulateRequest()),
      this.pipelines.compile(this.patchRequest()),
    ]);
    for (const job of frame.cloth) {
      this.rigBuffers(job);
      for (const palette of job.palettes) this.patchBuffers(job, palette);
    }
  }

  prepare(frame: ComputeFrame): boolean {
    this.dispatches.length = 0;
    for (const job of frame.cloth) {
      if (job.rig.particleCount > 0) this.dispatches.push(this.prepareJob(job, frame));
    }
    return this.dispatches.length > 0;
  }

  encode(jobs: ComputeJobs): void {
    const pass = jobs.pass('cloth');
    pass.setPipeline(this.pipelines.get(this.simulateRequest()));
    for (const dispatch of this.dispatches) {
      pass.setBindGroup(0, dispatch.simulate);
      pass.dispatchWorkgroups(1);
    }
    pass.setPipeline(this.pipelines.get(this.patchRequest()));
    for (const dispatch of this.dispatches) {
      for (const patch of dispatch.patches) {
        pass.setBindGroup(0, patch.bindGroup);
        pass.dispatchWorkgroups(patch.workgroups);
      }
    }
  }

  private prepareJob(job: ClothJob, frame: ComputeFrame): ClothDispatch {
    const { rig } = job;
    const owner = clothOwner(job);
    const n = rig.particleCount;
    const state = this.buffer(owner, 'state', n * STATE_BYTES, GPUBufferUsage.STORAGE);
    const anim = this.buffer(owner, 'anim', n * MATRIX_BYTES, GPUBufferUsage.STORAGE);
    const colliders = this.buffer(
      owner,
      'colliders',
      Math.max(1, rig.colliders.count) * 2 * COLLIDER_BYTES,
      GPUBufferUsage.STORAGE,
    );
    const step = this.buffer(owner, 'step', STEP_BYTES, GPUBufferUsage.UNIFORM);
    const world = this.buffer(owner, 'world', n * MATRIX_BYTES, GPUBufferUsage.STORAGE);

    const queue = this.device.queue;
    // A particle's weight rides in its animated matrix's unused column 0 w (cloth_simulate.wgsl)
    for (let i = 0; i < n; i++) job.anim[i * 16 + 3] = job.weights[i];
    queue.writeBuffer(anim, 0, job.anim);
    if (rig.colliders.count > 0) {
      const bytes = rig.colliders.count * 2 * COLLIDER_BYTES;
      if (this.colliderData.byteLength < bytes) this.colliderData = new ArrayBuffer(bytes);
      packClothColliders(job, this.colliderData);
      queue.writeBuffer(colliders, 0, this.colliderData, 0, bytes);
    }
    packClothStep(job, this.stepData);
    queue.writeBuffer(step, 0, this.stepData);

    const statics = this.rigBuffers(job);
    const simulate = this.bindGroupManager.ensureBindGroup(scoped(owner, 'simulate'), () => ({
      layout: this.getSimulateLayout(),
      entries: [
        step,
        statics.particles,
        statics.indices,
        statics.cloths,
        anim,
        colliders,
        state,
        world,
        statics.slack,
      ].map((buffer, binding) => ({ binding, resource: { buffer } })),
      label: `cloth_simulate_${job.entityId}`,
    }));

    const patches = job.palettes.map((palette) => {
      const { list, count } = this.patchBuffers(job, palette);
      const target = this.mvpUniformManager.jointPalette(
        job,
        palette.skinKey,
        palette.matrices,
        frame,
      );
      // The skin's palette alternates between two buffers frame by frame (the previous one
      // is the TAA velocity's): one group per buffer
      const bindGroup = this.bindGroupManager.ensureBindGroup(
        scoped(instanceKey(job, palette.skinKey), `clothPatch|${target.label}`),
        () => ({
          layout: this.getPatchLayout(),
          entries: [count, world, list, target].map((buffer, binding) => ({
            binding,
            resource: { buffer },
          })),
          label: `cloth_patch_${palette.skinKey}`,
        }),
      );
      return {
        bindGroup,
        workgroups: Math.ceil(clothPatchCount(palette) / CLOTH_PATCH_WORKGROUP),
      };
    });
    return { simulate, patches };
  }

  // Per-entity buffer, rewritten or GPU-written every frame
  private buffer(
    owner: OwnedKey,
    part: string,
    size: number,
    usage: GPUBufferUsageFlags,
  ): GPUBuffer {
    return this.bufferManager.createCustomBuffer(scoped(owner, part), {
      type: usage & GPUBufferUsage.UNIFORM ? BufferType.UNIFORM : BufferType.STORAGE,
      size,
      usage: usage | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
  }

  // The asset's rig tables, packed and uploaded the first time a character of it steps
  private rigBuffers(job: ClothJob) {
    const key = dataKey(job, `cloth_${job.assetId}`);
    const particles = scoped(key, 'particles');
    const indices = scoped(key, 'indices');
    const cloths = scoped(key, 'cloths');
    const slack = scoped(key, 'slack');
    const ready = this.bufferManager.getBuffer(particles);
    if (ready) {
      return {
        particles: ready,
        indices: this.bufferManager.getBuffer(indices)!,
        cloths: this.bufferManager.getBuffer(cloths)!,
        slack: this.bufferManager.getBuffer(slack)!,
      };
    }
    const packed = packClothRig(job.rig);
    return {
      particles: this.bufferManager.createStorageBuffer(particles, { data: packed.particles }),
      indices: this.bufferManager.createStorageBuffer(indices, {
        data: packed.indices.buffer as ArrayBuffer,
      }),
      cloths: this.bufferManager.createStorageBuffer(cloths, { data: packed.cloths }),
      slack: this.bufferManager.createStorageBuffer(slack, {
        data: packed.slack.buffer as ArrayBuffer,
      }),
    };
  }

  // A skin's patch list and its count uniform, the asset's
  private patchBuffers(job: ClothJob, palette: ClothPalette) {
    const key = dataKey(job, `cloth_${job.assetId}_s${palette.skinIndex}`);
    const listId = scoped(key, 'patches');
    const countId = scoped(key, 'count');
    const ready = this.bufferManager.getBuffer(listId);
    if (ready) return { list: ready, count: this.bufferManager.getBuffer(countId)! };
    const { patches, step } = packClothPatches(palette);
    const count = this.bufferManager.createCustomBuffer(countId, {
      type: BufferType.UNIFORM,
      size: PATCH_STEP_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(count, 0, step);
    return { list: this.bufferManager.createStorageBuffer(listId, { data: patches }), count };
  }

  private getSimulateLayout(): GPUBindGroupLayout {
    this.simulateLayout ??= this.device.createBindGroupLayout({
      label: 'cloth_simulate',
      entries: (
        [
          'uniform',
          'read-only-storage',
          'read-only-storage',
          'read-only-storage',
          'read-only-storage',
          'read-only-storage',
          'storage',
          'storage',
          'read-only-storage',
        ] as const
      ).map((type, binding) => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type } })),
    });
    return this.simulateLayout;
  }

  private getPatchLayout(): GPUBindGroupLayout {
    this.patchLayout ??= this.device.createBindGroupLayout({
      label: 'cloth_patch',
      entries: (['uniform', 'read-only-storage', 'read-only-storage', 'storage'] as const).map(
        (type, binding) => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type } }),
      ),
    });
    return this.patchLayout;
  }

  private simulateRequest(): ComputePipelineRequest {
    return {
      key: 'simulate',
      describe: () => ({
        label: 'cloth_simulate',
        layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.getSimulateLayout()] }),
        compute: {
          module: this.shaderManager.getShaderModule(CLOTH_SIMULATE_SHADER),
          entryPoint: 'simulate',
        },
      }),
    };
  }

  private patchRequest(): ComputePipelineRequest {
    return {
      key: 'patch',
      describe: () => ({
        label: 'cloth_patch_palette',
        layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.getPatchLayout()] }),
        compute: {
          module: this.shaderManager.getShaderModule(PALETTE_PATCH_SHADER),
          entryPoint: 'patch_palette',
        },
      }),
    };
  }
}
