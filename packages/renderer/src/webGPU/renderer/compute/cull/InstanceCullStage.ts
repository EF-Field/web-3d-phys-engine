import type { ReadonlyMat4 } from 'gl-matrix';

import type { InstanceCullSet } from '../../../../frame/types';
import { MESH_INSTANCE_FLOATS } from '../../../../frame/types';
import { BindGroupManager } from '../../../core/BindGroupManager';
import { BufferManager } from '../../../core/BufferManager';
import { Inject, ServiceTokens } from '../../../core/decorators';
import { ComputePipelineCache, ComputePipelineRequest } from '../../../core/pipeline/PipelineCache';
import { entityRoot, ownedKey, type OwnedKey, scoped } from '../../../core/resourceGraph';
import { INSTANCE_CULL_SHADER } from '../../../core/shaders/create';
import { ShaderManager } from '../../../core/shaders/ShaderManager';
import { BufferType } from '../../../core/types';
import { frustumPlanes } from '../../frame/frustum';
import { growCapacity, INDIRECT_DRAW_BYTES } from '../../instancing/instanceStream';
import type { ComputeFrame, ComputeJobs, ComputeStage } from '../ComputeStage';

/** The views a cull set is drawn from: the forward pass's camera, the scene shadow's light. */
export type CullViewName = 'camera' | 'shadow';

/** A view as the cull reads it. */
export interface CullView {
  name: CullViewName;
  viewProj: ReadonlyMat4;
  // A world-space length times this over its clip w is its size on the view's target, in pixels
  pixelScale: number;
}

// core/instance_cull_types.wgsl CullView
const VIEW_FLOATS = 32;
const WORKGROUP = 64;
// Instances smaller than this on the view's target draw nothing worth their cost
const MIN_PIXELS = 1;

const setOwner = (set: InstanceCullSet): OwnedKey => ownedKey(set.key, entityRoot(set.entityId));

/**
 * A view's output of a cull set, its entity's: the visible records (vertex buffer 1 of the set's
 * batches, each draw's in its own range) and one indirect draw per batch. The stage writing them
 * and the passes drawing them find them here.
 */
export function cullViewBuffers(
  bufferManager: BufferManager,
  set: InstanceCullSet,
  view: CullViewName,
): { records: GPUBuffer; args: GPUBuffer } {
  const owner = setOwner(set);
  const count = set.draws.length;
  return {
    records: bufferManager.sizedBuffer(scoped(owner, `${view}/records`), {
      type: BufferType.STORAGE,
      size: growCapacity(count) * MESH_INSTANCE_FLOATS * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    }),
    args: bufferManager.sizedBuffer(scoped(owner, `${view}/args`), {
      type: BufferType.STORAGE,
      size: Math.max(1, set.ranges.length / 2) * INDIRECT_DRAW_BYTES,
      usage:
        GPUBufferUsage.INDIRECT |
        GPUBufferUsage.STORAGE |
        GPUBufferUsage.COPY_DST |
        GPUBufferUsage.COPY_SRC,
    }),
  };
}

interface CullDispatch {
  bindGroup: GPUBindGroup;
  workgroups: number;
}

/**
 * Culls the frame's instance cull sets (shaders/compute/instance_cull.wgsl) against every view
 * that draws them: one dispatch per set and view, each instance's sphere against the view's six
 * planes and its size on the target. A view's draws start each frame with the batches' index
 * counts and no instances; the dispatch counts in what it keeps.
 */
export class InstanceCullStage implements ComputeStage {
  private readonly pipelines = new ComputePipelineCache(() => this.device);
  private layout?: GPUBindGroupLayout;
  private readonly dispatches: CullDispatch[] = [];
  private readonly viewData = new Float32Array(VIEW_FLOATS);
  // The static inputs each set's buffers hold, keyed by the buffer as InstanceStage's are
  private readonly resident = new WeakMap<GPUBuffer, InstanceCullSet>();

  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.BUFFER_MANAGER) private accessor bufferManager!: BufferManager;
  @Inject(ServiceTokens.BIND_GROUP_MANAGER) private accessor bindGroupManager!: BindGroupManager;
  @Inject(ServiceTokens.SHADER_MANAGER) private accessor shaderManager!: ShaderManager;

  async preload(frame: ComputeFrame): Promise<void> {
    await this.pipelines.compile(this.request());
    for (const set of cullSets(frame).keys()) this.inputs(set);
  }

  prepare(frame: ComputeFrame): boolean {
    this.dispatches.length = 0;
    const sets = cullSets(frame);
    for (const [set, indexCounts] of sets) {
      const inputs = this.inputs(set);
      const args = initialArgs(set, indexCounts);
      for (const view of frame.cullViews) {
        const output = cullViewBuffers(this.bufferManager, set, view.name);
        this.device.queue.writeBuffer(output.args, 0, args);
        const uniform = this.bufferManager.createCustomBuffer(
          scoped(setOwner(set), `${view.name}/view`),
          {
            type: BufferType.UNIFORM,
            size: VIEW_FLOATS * 4,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
          },
        );
        packView(this.viewData, view, set.draws.length);
        this.device.queue.writeBuffer(uniform, 0, this.viewData);
        const bindGroup = this.bindGroupManager.ensureBindGroup(
          scoped(setOwner(set), `${view.name}/cull`),
          () => ({
            layout: this.getLayout(),
            entries: [
              uniform,
              inputs.spheres,
              inputs.draws,
              inputs.records,
              output.records,
              output.args,
              inputs.ranges,
            ].map((buffer, binding) => ({ binding, resource: { buffer } })),
            label: `instance_cull_${set.key}_${view.name}`,
          }),
        );
        this.dispatches.push({
          bindGroup,
          workgroups: Math.ceil(set.draws.length / WORKGROUP),
        });
      }
    }
    return this.dispatches.length > 0;
  }

  encode(jobs: ComputeJobs): void {
    const pass = jobs.pass('cull');
    pass.setPipeline(this.pipelines.get(this.request()));
    for (const dispatch of this.dispatches) {
      pass.setBindGroup(0, dispatch.bindGroup);
      pass.dispatchWorkgroups(dispatch.workgroups);
    }
  }

  // The set's records, spheres and draw indices, uploaded once per set
  private inputs(set: InstanceCullSet) {
    const owner = setOwner(set);
    const count = Math.max(1, set.draws.length);
    const storage = (part: string, size: number) =>
      this.bufferManager.sizedBuffer(scoped(owner, part), {
        type: BufferType.STORAGE,
        size,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
    const records = storage('source', count * MESH_INSTANCE_FLOATS * 4);
    const spheres = storage('spheres', count * 16);
    const draws = storage('draws', count * 4);
    const ranges = storage('ranges', Math.max(2, set.ranges.length) * 4);
    if (this.resident.get(records) !== set) {
      this.resident.set(records, set);
      const queue = this.device.queue;
      queue.writeBuffer(records, 0, set.records);
      queue.writeBuffer(spheres, 0, set.spheres);
      queue.writeBuffer(draws, 0, set.draws);
      queue.writeBuffer(ranges, 0, set.ranges);
    }
    return { records, spheres, draws, ranges };
  }

  private getLayout(): GPUBindGroupLayout {
    this.layout ??= this.device.createBindGroupLayout({
      label: 'instance_cull',
      entries: (
        [
          'uniform',
          'read-only-storage',
          'read-only-storage',
          'read-only-storage',
          'storage',
          'storage',
          'read-only-storage',
        ] as const
      ).map((type, binding) => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type } })),
    });
    return this.layout;
  }

  private request(): ComputePipelineRequest {
    return {
      key: 'cull',
      describe: () => ({
        label: 'instance_cull',
        layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.getLayout()] }),
        compute: {
          module: this.shaderManager.getShaderModule(INSTANCE_CULL_SHADER),
          entryPoint: 'cull_instances',
        },
      }),
    };
  }
}

// The frame's cull sets, with the index count of each draw a batch draws
function cullSets(frame: ComputeFrame): Map<InstanceCullSet, Map<number, number>> {
  const sets = new Map<InstanceCullSet, Map<number, number>>();
  for (const batch of frame.instances) {
    const { records } = batch;
    if (records.kind !== 'culled' || records.set.draws.length === 0) continue;
    let draws = sets.get(records.set);
    if (!draws) sets.set(records.set, (draws = new Map()));
    draws.set(records.draw, batch.geometryData.indexCount);
  }
  return sets;
}

// drawIndexedIndirect's arguments per draw: its index count, no instances yet
function initialArgs(set: InstanceCullSet, indexCounts: Map<number, number>): Uint32Array {
  const draws = set.ranges.length / 2;
  const args = new Uint32Array(Math.max(1, draws) * 5);
  for (let draw = 0; draw < draws; draw++) args[draw * 5] = indexCounts.get(draw) ?? 0;
  return args;
}

/**
 * Where batch `draw` of a set finds what a view kept: the visible records bound from its range's
 * first record on, and its indirect draw.
 */
export function cullViewDraw(
  bufferManager: BufferManager,
  set: InstanceCullSet,
  draw: number,
  view: CullViewName,
): { records: GPUBuffer; recordsOffset: number; args: GPUBuffer; argsOffset: number } {
  const buffers = cullViewBuffers(bufferManager, set, view);
  return {
    records: buffers.records,
    recordsOffset: set.ranges[draw * 2] * MESH_INSTANCE_FLOATS * 4,
    args: buffers.args,
    argsOffset: draw * INDIRECT_DRAW_BYTES,
  };
}

// The view's inward planes (frame/frustum.ts), normalized so a sphere's radius compares with
// their distance, then its clip w row and the size test
function packView(out: Float32Array, view: CullView, count: number): void {
  frustumPlanes(view.viewProj, out);
  for (let p = 0; p < 6; p++) {
    const length = Math.hypot(out[p * 4], out[p * 4 + 1], out[p * 4 + 2]) || 1;
    for (let i = 0; i < 4; i++) out[p * 4 + i] /= length;
  }
  const m = view.viewProj;
  out.set([m[3], m[7], m[11], m[15]], 24);
  out[28] = view.pixelScale;
  out[29] = MIN_PIXELS;
  new Uint32Array(out.buffer, out.byteOffset + 30 * 4, 1)[0] = count;
  out[31] = 0;
}
