import { FIELD_WORKGROUP, type FieldJob, type FieldProgram } from '../../../../frame/fields';
import {
  packParams,
  paramLayout,
  type ParamLayout,
  paramStructWGSL,
} from '../../../../params/layout';
import { BindGroupManager } from '../../../core/BindGroupManager';
import { BufferManager } from '../../../core/BufferManager';
import { Inject, ServiceTokens } from '../../../core/decorators';
import { instanceKey } from '../../../core/drawOwnership';
import { ComputePipelineCache, ComputePipelineRequest } from '../../../core/pipeline/PipelineCache';
import { scoped } from '../../../core/resourceGraph';
import { createComputeShaderModule } from '../../../core/shaders/create';
import { registerShaderFragment } from '../../../core/shaders/registry';
import { ShaderManager } from '../../../core/shaders/ShaderManager';
import { BufferType } from '../../../core/types';
import type { ComputeFrame, ComputeStage } from '../ComputeStage';

const ACCESS_WGSL = 'compute/fields/access.wgsl';

// A program as the stage runs it: its params layout, and its shader module once registered
interface FieldProgramRun {
  readonly program: FieldProgram;
  readonly layout: ParamLayout;
  readonly paramData: ArrayBuffer;
}

interface FieldDispatch {
  run: FieldProgramRun;
  bindGroup: GPUBindGroup;
  steps: number;
  workgroups: number;
}

function constant(field: string): string {
  return `F_${field.replace(/([a-z0-9])([A-Z]+)/g, '$1_$2').toUpperCase()}`;
}

/**
 * Runs the frame's field simulations: a job's rearrangement when it asks for one, its writes,
 * its `begin` kernels, then its steps, one
 * dispatch per kernel of its program (supplied by the simulation, registered on first sight)
 * and one thread per cell. The GPU holds the authoritative state; the owner feeds it through
 * the fields it writes and reads it back when it asks.
 *
 * Resources are the simulation's entity's: the state (every field, `cells` floats each, in the
 * program's order) and the params.
 */
export class FieldStage implements ComputeStage {
  private readonly pipelines = new ComputePipelineCache(() => this.device);
  private layout?: GPUBindGroupLayout;
  private rearrangeLayout?: GPUBindGroupLayout;
  private readonly dispatches: FieldDispatch[] = [];
  private readonly runs = new Map<FieldProgram, FieldProgramRun>();
  private readonly reading = new WeakSet<GPUBuffer>();
  private zeros = new Float32Array(0);

  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.BUFFER_MANAGER) private accessor bufferManager!: BufferManager;
  @Inject(ServiceTokens.BIND_GROUP_MANAGER) private accessor bindGroupManager!: BindGroupManager;
  @Inject(ServiceTokens.SHADER_MANAGER) private accessor shaderManager!: ShaderManager;

  async preload(frame: ComputeFrame): Promise<void> {
    const runs = new Set(frame.fields.map((job) => this.run(job.program)));
    await Promise.all(
      [...runs].flatMap((run) =>
        [
          ...this.kernels(run.program).map((kernel) => this.request(run.program, kernel)),
          ...(run.program.rearrange ?? []).map((kernel) => this.request(run.program, kernel, true)),
        ].map((request) => this.pipelines.compile(request)),
      ),
    );
  }

  prepare(frame: ComputeFrame): boolean {
    this.dispatches.length = 0;
    for (const job of frame.fields) this.dispatches.push(this.prepareJob(job));
    return this.dispatches.length > 0;
  }

  encode(pass: GPUComputePassEncoder): void {
    for (const dispatch of this.dispatches) {
      const { program } = dispatch.run;
      const pipeline = (kernel: string) => this.pipelines.get(this.request(program, kernel));
      const begin = program.begin.map(pipeline);
      const step = program.step.map(pipeline);
      pass.setBindGroup(0, dispatch.bindGroup);
      for (const kernel of begin) {
        pass.setPipeline(kernel);
        pass.dispatchWorkgroups(dispatch.workgroups);
      }
      for (let i = 0; i < dispatch.steps; i++) {
        for (const kernel of step) {
          pass.setPipeline(kernel);
          pass.dispatchWorkgroups(dispatch.workgroups);
        }
      }
    }
  }

  private prepareJob(job: FieldJob): FieldDispatch {
    const owner = instanceKey(job, `field_${job.key}`);
    const queue = this.device.queue;
    const run = this.run(job.program);
    const { program } = run;
    const cells = Math.max(1, job.cells);
    const index = (name: string): number => {
      const at = program.fields.indexOf(name);
      if (at < 0) throw new Error(`field program ${program.id} has no field ${name}`);
      return at;
    };

    const state = this.bufferManager.sizedBuffer(scoped(owner, 'state'), {
      type: BufferType.STORAGE,
      size: program.fields.length * cells * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    // The copy is submitted here, ahead of the clearing and of the writes below
    if (job.readback && !this.reading.has(state)) {
      const { clear, done } = job.readback;
      this.reading.add(state);
      this.bufferManager.readBuffer(state, 0, program.fields.length * cells * 4).then(
        (data) => {
          this.reading.delete(state);
          done(new Float32Array(data));
        },
        // The simulation went away (its state destroyed) or the device was lost
        () => this.reading.delete(state),
      );
      if (this.zeros.length < cells) this.zeros = new Float32Array(cells);
      for (const name of clear)
        queue.writeBuffer(state, index(name) * cells * 4, this.zeros, 0, cells);
    }
    const params = this.bufferManager.sizedBuffer(scoped(owner, 'params'), {
      type: BufferType.UNIFORM,
      size: run.layout.byteSize,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    packParams(run.layout, { ...job.params, cells }, run.paramData);
    queue.writeBuffer(params, 0, run.paramData);

    if (job.rearrange && program.rearrange?.length)
      this.rearrange(run, owner, params, state, cells);
    for (const [name, values] of job.write ?? []) {
      if (values.length !== cells) {
        throw new Error(
          `field ${name} of ${program.id}: ${values.length} values for ${cells} cells`,
        );
      }
      queue.writeBuffer(state, index(name) * cells * 4, values);
    }

    const id = scoped(owner, 'bindGroup');
    const bindGroup = this.bindGroupManager.createBindGroup(id, {
      layout: this.bindGroupLayout(),
      entries: [params, state].map((buffer, binding) => ({ binding, resource: { buffer } })),
      label: id.id,
    });
    return {
      run,
      bindGroup,
      steps: job.steps,
      workgroups: Math.ceil(cells / FIELD_WORKGROUP),
    };
  }

  // The program's rearrange kernels over a copy of the state, submitted here: ahead of the
  // frame's writes, which the queue takes in order, and of its pass
  private rearrange(
    run: FieldProgramRun,
    owner: ReturnType<typeof instanceKey>,
    params: GPUBuffer,
    state: GPUBuffer,
    cells: number,
  ): void {
    const { program } = run;
    const size = program.fields.length * cells * 4;
    const kept = this.bufferManager.sizedBuffer(scoped(owner, 'kept'), {
      type: BufferType.STORAGE,
      size,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const id = scoped(owner, 'rearrangeBindGroup');
    const bindGroup = this.bindGroupManager.createBindGroup(id, {
      layout: this.rearrangeBindGroupLayout(),
      entries: [params, state, kept].map((buffer, binding) => ({ binding, resource: { buffer } })),
      label: id.id,
    });
    const encoder = this.device.createCommandEncoder({ label: `${program.id}_rearrange` });
    encoder.copyBufferToBuffer(state, 0, kept, 0, size);
    const pass = encoder.beginComputePass();
    pass.setBindGroup(0, bindGroup);
    for (const kernel of program.rearrange ?? []) {
      pass.setPipeline(this.pipelines.get(this.request(program, kernel, true)));
      pass.dispatchWorkgroups(Math.ceil(cells / FIELD_WORKGROUP));
    }
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  private rearrangeBindGroupLayout(): GPUBindGroupLayout {
    this.rearrangeLayout ??= this.device.createBindGroupLayout({
      label: 'field_rearrange',
      entries: (['uniform', 'storage', 'read-only-storage'] as const).map((type, binding) => ({
        binding,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type },
      })),
    });
    return this.rearrangeLayout;
  }

  private bindGroupLayout(): GPUBindGroupLayout {
    this.layout ??= this.device.createBindGroupLayout({
      label: 'field_step',
      entries: (['uniform', 'storage'] as const).map((type, binding) => ({
        binding,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type },
      })),
    });
    return this.layout;
  }

  // A program seen for the first time: its fragments, its params struct and its field
  // constants into the shader registry, and its module
  private run(program: FieldProgram): FieldProgramRun {
    let run = this.runs.get(program);
    if (run) return run;
    const layout = paramLayout({ cells: { type: 'i32', default: 0 }, ...program.params });
    const params = `${program.id}/params.wgsl`;
    registerShaderFragment(
      params,
      [
        `// Generated from the field program ${program.id}.`,
        paramStructWGSL('FieldParams', layout),
        ...program.fields.map((field, i) => `const ${constant(field)}: u32 = ${i}u;`),
        `const FIELD_COUNT: u32 = ${program.fields.length}u;`,
        '',
      ].join('\n'),
    );
    const fragments = [...program.fragments].map(([file, source]) => {
      const path = `${program.id}/${file}`;
      registerShaderFragment(path, source);
      return path;
    });
    const main = fragments.pop();
    if (!main) throw new Error(`field program ${program.id} has no fragments`);
    this.shaderManager.registerShaderModule(
      createComputeShaderModule(
        program.id,
        main,
        [params, ACCESS_WGSL, ...fragments],
        `Field simulation (${program.id}): one dispatch per kernel`,
      ),
    );
    run = { program, layout, paramData: new ArrayBuffer(layout.byteSize) };
    this.runs.set(program, run);
    return run;
  }

  private kernels(program: FieldProgram): string[] {
    return [...new Set([...program.begin, ...program.step])];
  }

  private request(
    program: FieldProgram,
    kernel: string,
    rearrange = false,
  ): ComputePipelineRequest {
    return {
      key: `${program.id}:${kernel}`,
      describe: () => ({
        label: `${program.id}_${kernel}`,
        layout: this.device.createPipelineLayout({
          bindGroupLayouts: [rearrange ? this.rearrangeBindGroupLayout() : this.bindGroupLayout()],
        }),
        compute: {
          module: this.shaderManager.getShaderModule(program.id),
          entryPoint: kernel,
        },
      }),
    };
  }
}
