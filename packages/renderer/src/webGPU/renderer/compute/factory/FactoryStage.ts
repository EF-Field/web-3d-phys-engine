import type { FactoryJob, FactoryTableSet, FactoryTickProgram } from '../../../../frame/factory';
import { MESH_INSTANCE_FLOATS } from '../../../../frame/types';
import { BindGroupManager } from '../../../core/BindGroupManager';
import { BufferManager } from '../../../core/BufferManager';
import { Inject, ServiceTokens } from '../../../core/decorators';
import { instanceKey } from '../../../core/drawOwnership';
import { ComputePipelineCache, ComputePipelineRequest } from '../../../core/pipeline/PipelineCache';
import { type OwnedKey, scoped } from '../../../core/resourceGraph';
import { createComputeShaderModule } from '../../../core/shaders/create';
import { registerShaderFragment } from '../../../core/shaders/registry';
import { ShaderManager } from '../../../core/shaders/ShaderManager';
import { BufferType } from '../../../core/types';
import { instanceStreamBuffers } from '../../instancing/instanceStream';
import type { ComputeFrame, ComputeJobs, ComputeStage } from '../ComputeStage';
import {
  FACTORY_BINDINGS,
  FACTORY_EMIT,
  FACTORY_FINISH,
  FactoryProgramLayout,
  factoryScalar,
  factoryWorkgroups,
  type PackedTables,
  type TableOffsets,
} from './factoryLayout';

const TABLES_WGSL = 'compute/factory/tables.wgsl';
const EMIT_WGSL = 'compute/factory/emit.wgsl';

// A tick program as the stage runs it: its layout, and its shader modules once registered
interface FactoryProgramRun {
  readonly layout: FactoryProgramLayout;
  readonly tickModule: string;
  readonly emitModule: string;
  readonly paramData: ArrayBuffer;
}

interface FactoryDispatch {
  run: FactoryProgramRun;
  bindGroup: GPUBindGroup;
  ticks: number;
  nodeWorkgroups: number;
  lineWorkgroups: number;
}

/**
 * Runs the frame's factory simulations: the job's ticks, one node-parallel dispatch per kernel of
 * its tick program (supplied by the simulation, registered on first sight), then the belt items into the cargo instance stream and
 * the pipes' fluid into the fluid stream, which the factory's batches draw indirectly. The GPU holds the authoritative state; the CPU sends
 * a whole state when it replaces it (the first frame, after an edit) and reads it back when it
 * asks.
 *
 * Resources are the factory entity's: the packed graph, the state, the params and the record
 * counts. A graph is packed once (its object identity is its version) and uploaded when the
 * buffer holds another.
 */
export class FactoryStage implements ComputeStage {
  private readonly pipelines = new ComputePipelineCache(() => this.device);
  private layout?: GPUBindGroupLayout;
  private readonly dispatches: FactoryDispatch[] = [];
  private readonly runs = new Map<FactoryTickProgram, FactoryProgramRun>();
  private readonly zero = new Uint32Array(2);
  private readonly packedGraphs = new WeakMap<FactoryTableSet, PackedTables>();
  // What each GPU copy holds: the graph a graph buffer was written from, the table layout a
  // state buffer was written with, and the state buffers with a readback on the way
  private readonly graphOf = new WeakMap<GPUBuffer, FactoryTableSet>();
  private readonly stateLayoutOf = new WeakMap<GPUBuffer, TableOffsets>();
  private readonly reading = new WeakSet<GPUBuffer>();

  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.BUFFER_MANAGER) private accessor bufferManager!: BufferManager;
  @Inject(ServiceTokens.BIND_GROUP_MANAGER) private accessor bindGroupManager!: BindGroupManager;
  @Inject(ServiceTokens.SHADER_MANAGER) private accessor shaderManager!: ShaderManager;

  async preload(frame: ComputeFrame): Promise<void> {
    const runs = new Set(frame.factories.map((job) => this.run(job.program)));
    await Promise.all(
      [...runs].flatMap((run) =>
        this.kernels(run).map((kernel) => this.pipelines.compile(this.request(run, kernel))),
      ),
    );
  }

  prepare(frame: ComputeFrame): boolean {
    this.dispatches.length = 0;
    for (const job of frame.factories) {
      const dispatch = this.prepareJob(job);
      if (dispatch) this.dispatches.push(dispatch);
    }
    return this.dispatches.length > 0;
  }

  encode(jobs: ComputeJobs): void {
    const pass = jobs.pass('factory');
    for (const dispatch of this.dispatches) {
      const { run } = dispatch;
      const phases = run.layout.program.kernels.map((kernel) =>
        this.pipelines.get(this.request(run, kernel)),
      );
      pass.setBindGroup(0, dispatch.bindGroup);
      for (let tick = 0; tick < dispatch.ticks; tick++) {
        for (const pipeline of phases) {
          pass.setPipeline(pipeline);
          pass.dispatchWorkgroups(dispatch.nodeWorkgroups);
        }
      }
      pass.setPipeline(this.pipelines.get(this.request(run, FACTORY_EMIT)));
      pass.dispatchWorkgroups(dispatch.lineWorkgroups);
      pass.setPipeline(this.pipelines.get(this.request(run, FACTORY_FINISH)));
      pass.dispatchWorkgroups(1);
    }
  }

  private prepareJob(job: FactoryJob): FactoryDispatch | undefined {
    const owner = instanceKey(job, `factory_${job.entityId}`);
    const queue = this.device.queue;
    const run = this.run(job.program);
    const { layout } = run;

    const graph = this.packedGraph(layout, job);
    const graphBuffer = this.buffer(owner, 'graph', graph.data.byteLength, GPUBufferUsage.STORAGE);
    if (this.graphOf.get(graphBuffer) !== job.graph) {
      queue.writeBuffer(graphBuffer, 0, graph.data);
      this.graphOf.set(graphBuffer, job.graph);
    }

    let stateBuffer: GPUBuffer | undefined;
    if (job.state) {
      const state = layout.packState(job.state);
      stateBuffer = this.buffer(owner, 'state', state.data.byteLength, GPUBufferUsage.STORAGE);
      queue.writeBuffer(stateBuffer, 0, state.data);
      this.stateLayoutOf.set(stateBuffer, state.offsets);
    } else {
      stateBuffer = this.bufferManager.getBuffer(scoped(owner, 'state'));
    }
    const stateLayout = stateBuffer && this.stateLayoutOf.get(stateBuffer);
    // Nothing to run before the CPU has sent a state
    if (!stateBuffer || !stateLayout) return undefined;
    if (job.readback) this.readback(layout, stateBuffer, stateLayout, job.readback);

    const { cargo, fluid } = job;
    const stream = instanceStreamBuffers(this.bufferManager, cargo.stream);
    const fluidStream = instanceStreamBuffers(this.bufferManager, fluid.stream);
    const counts = this.buffer(owner, 'counts', this.zero.byteLength, GPUBufferUsage.STORAGE);
    queue.writeBuffer(counts, 0, this.zero);

    const records = (buffer: GPUBuffer) => buffer.size / (MESH_INSTANCE_FLOATS * 4);
    const params = this.buffer(owner, 'params', layout.paramsBytes, GPUBufferUsage.UNIFORM);
    layout.packParams(
      run.paramData,
      job.graph,
      graph.offsets,
      stateLayout,
      { draws: cargo.stream.draws, capacity: records(stream.records), height: cargo.height },
      {
        draws: fluid.stream.draws,
        capacity: records(fluidStream.records),
        height: fluid.height,
        radius: fluid.radius,
        scale: fluid.scale,
      },
    );
    queue.writeBuffer(params, 0, run.paramData);

    const id = scoped(owner, 'bindGroup');
    const bindGroup = this.bindGroupManager.createBindGroup(id, {
      layout: this.bindGroupLayout(),
      entries: [
        params,
        graphBuffer,
        stateBuffer,
        stream.records,
        counts,
        stream.args,
        fluidStream.records,
        fluidStream.args,
      ].map((buffer, binding) => ({ binding, resource: { buffer } })),
      label: id.id,
    });
    return {
      run,
      bindGroup,
      ticks: job.ticks,
      nodeWorkgroups: factoryWorkgroups(factoryScalar(job.graph, 'nodeCount')),
      lineWorkgroups: factoryWorkgroups(factoryScalar(job.graph, 'lineCount')),
    };
  }

  // The state as it stands now, before this frame's ticks: copied in a submission of its own,
  // which the queue orders ahead of the frame's. One readback per factory at a time; a request
  // while one is on the way is dropped, and the CPU asks again.
  private readback(
    layout: FactoryProgramLayout,
    stateBuffer: GPUBuffer,
    offsets: TableOffsets,
    request: NonNullable<FactoryJob['readback']>,
  ): void {
    if (this.reading.has(stateBuffer)) return;
    this.reading.add(stateBuffer);
    this.bufferManager.readBuffer(stateBuffer).then(
      (data) => {
        this.reading.delete(stateBuffer);
        request.done(layout.unpackState(new Int32Array(data), offsets, request.into));
      },
      // The factory went away (its state buffer destroyed) or the device was lost
      () => this.reading.delete(stateBuffer),
    );
  }

  private packedGraph(layout: FactoryProgramLayout, job: FactoryJob): PackedTables {
    let packed = this.packedGraphs.get(job.graph);
    if (!packed) {
      packed = layout.packGraph(job.graph, job.cargo, job.fluid);
      this.packedGraphs.set(job.graph, packed);
    }
    return packed;
  }

  private buffer(owner: OwnedKey, part: string, size: number, usage: GPUBufferUsageFlags) {
    return this.bufferManager.sizedBuffer(scoped(owner, part), {
      type: usage & GPUBufferUsage.UNIFORM ? BufferType.UNIFORM : BufferType.STORAGE,
      size,
      usage: usage | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
  }

  private bindGroupLayout(): GPUBindGroupLayout {
    this.layout ??= this.device.createBindGroupLayout({
      label: 'factory_tick',
      entries: FACTORY_BINDINGS.map((type, binding) => ({
        binding,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type },
      })),
    });
    return this.layout;
  }

  // A program seen for the first time: its fragments and its params struct into the shader
  // registry, and two modules, its tick kernels and the emit kernels over its tables
  private run(program: FactoryTickProgram): FactoryProgramRun {
    let run = this.runs.get(program);
    if (run) return run;
    const layout = new FactoryProgramLayout(program);
    const params = `${program.id}/params.wgsl`;
    registerShaderFragment(params, layout.paramsWgsl());
    const fragments = [...program.fragments].map(([file, source]) => {
      const path = `${program.id}/${file}`;
      registerShaderFragment(path, source);
      return path;
    });
    const main = fragments.pop();
    if (!main) throw new Error(`factory program ${program.id} has no fragments`);
    run = {
      layout,
      tickModule: program.id,
      emitModule: `${program.id}_emit`,
      paramData: new ArrayBuffer(layout.paramsBytes),
    };
    this.shaderManager.registerShaderModule(
      createComputeShaderModule(
        run.tickModule,
        main,
        [params, TABLES_WGSL, ...fragments],
        `Factory tick (${program.id}): one fixed step, one dispatch per kernel`,
      ),
    );
    this.shaderManager.registerShaderModule(
      createComputeShaderModule(
        run.emitModule,
        EMIT_WGSL,
        [params, TABLES_WGSL],
        `Factory (${program.id}): the belt items and fluid as instance records`,
      ),
    );
    this.runs.set(program, run);
    return run;
  }

  private kernels(run: FactoryProgramRun): string[] {
    return [...run.layout.program.kernels, FACTORY_EMIT, FACTORY_FINISH];
  }

  private request(run: FactoryProgramRun, kernel: string): ComputePipelineRequest {
    const emit = kernel === FACTORY_EMIT || kernel === FACTORY_FINISH;
    const module = emit ? run.emitModule : run.tickModule;
    return {
      key: `${module}:${kernel}`,
      describe: () => ({
        label: `${module}_${kernel}`,
        layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.bindGroupLayout()] }),
        compute: {
          module: this.shaderManager.getShaderModule(module),
          entryPoint: kernel,
        },
      }),
    };
  }
}
