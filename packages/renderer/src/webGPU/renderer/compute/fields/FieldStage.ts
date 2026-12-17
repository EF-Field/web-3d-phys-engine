import {
  FIELD_WORKGROUP,
  fieldSpan,
  type FieldJob,
  type FieldProgram,
  type FieldReadback,
  type FieldTiles,
} from '../../../../frame/fields';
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
import type { ComputeFrame, ComputeJobs, ComputeStage } from '../ComputeStage';

const ACCESS_WGSL = 'compute/fields/access.wgsl';
const TILES_WGSL = 'compute/fields/tiles.wgsl';
const TILES_SHADER = 'field_tiles';
// tiles.wgsl's workgroup sizes, and the bytes of its params
const TILE_WORKGROUP = 64;
const REDUCE_WORKGROUP = 256;
const TILE_PARAMS_BYTES = 48;

// A program as the stage runs it: its params layout, and its shader module once registered
interface FieldProgramRun {
  readonly program: FieldProgram;
  readonly layout: ParamLayout;
  readonly paramData: ArrayBuffer;
}

interface FieldDispatch {
  key: string;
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
  private tilesLayout?: GPUBindGroupLayout;
  private readonly dispatches: FieldDispatch[] = [];
  // By program id: a program built anew for the same content is the same program
  private readonly runs = new Map<string, FieldProgramRun>();
  private readonly reading = new WeakSet<GPUBuffer>();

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

  /**
   * The GPU state of the simulation `owner` names (its entity and key), as the frame's steps
   * leave it: every field of the program, `cells` floats each. Nothing before its first frame.
   */
  state(owner: { entityId: number; key: string }): GPUBuffer | undefined {
    return this.bufferManager.getBuffer(scoped(this.owner(owner), 'state'));
  }

  private owner(job: { entityId: number; key: string }) {
    return instanceKey(job, `field_${job.key}`);
  }

  prepare(frame: ComputeFrame): boolean {
    this.dispatches.length = 0;
    for (const job of frame.fields) this.dispatches.push(this.prepareJob(job));
    return this.dispatches.length > 0;
  }

  encode(jobs: ComputeJobs): void {
    for (const dispatch of this.dispatches) {
      const { program } = dispatch.run;
      const pass = jobs.pass(dispatch.key, dispatch.steps);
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
    const owner = this.owner(job);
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
    // The copy and the clearing behind it are submitted here, ahead of the writes below
    if (job.readback && !this.reading.has(state)) {
      const { done } = job.readback;
      this.reading.add(state);
      this.readCopy(owner, program, cells, state, job.readback, index).then(
        (copy) => {
          this.reading.delete(state);
          done(copy);
        },
        // The simulation went away (its state destroyed) or the device was lost
        () => this.reading.delete(state),
      );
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
    if (job.scatter) this.scatter(owner, program, cells, state, job.scatter);

    const id = scoped(owner, 'bindGroup');
    const bindGroup = this.bindGroupManager.createBindGroup(id, {
      layout: this.bindGroupLayout(),
      entries: [params, state].map((buffer, binding) => ({ binding, resource: { buffer } })),
      label: id.id,
    });
    return {
      key: job.key,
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

  // The span of fields, the sums and the tiles a read-back asks for, gathered and summed in one
  // submission ahead of the frame's writes and copied out together; the copy is mapped later
  private readCopy(
    owner: ReturnType<typeof instanceKey>,
    program: FieldProgram,
    cells: number,
    state: GPUBuffer,
    request: NonNullable<FieldJob['readback']>,
    index: (name: string) => number,
  ): Promise<FieldReadback> {
    const [first, count] = request.fields
      ? fieldSpan(program, request.fields)
      : [0, program.fields.length];
    const sums = request.sums ?? [];
    const groups = Math.ceil(cells / REDUCE_WORKGROUP);
    const tiles = request.tiles;
    const tileValues = tiles ? this.tileValues(tiles) : 0;
    const spanBytes = count * cells * 4;
    const sumBytes = sums.length * groups * 4;
    const tileBytes = tileValues * 4;
    const encoder = this.device.createCommandEncoder({ label: `${program.id}_readback` });
    let summed: GPUBuffer | undefined;
    let gathered: GPUBuffer | undefined;
    if (sums.length > 0 || tileValues > 0) {
      const pass = encoder.beginComputePass();
      if (sums.length > 0) {
        summed = this.tileOp(owner, 'reduce', program, cells, state, pass, {
          fields: sums,
          values: sums.length * groups,
          workgroups: [groups, sums.length],
        });
      }
      if (tiles && tileValues > 0) {
        gathered = this.tileOp(owner, 'gather', program, cells, state, pass, {
          tiles,
          fields: tiles.fields,
          values: tileValues,
          workgroups: [Math.ceil(tileValues / TILE_WORKGROUP), 1],
        });
      }
      pass.end();
    }
    const staging = this.device.createBuffer({
      label: `${program.id}_readback_staging`,
      size: Math.max(4, spanBytes + sumBytes + tileBytes),
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    if (spanBytes > 0) encoder.copyBufferToBuffer(state, first * cells * 4, staging, 0, spanBytes);
    if (summed) encoder.copyBufferToBuffer(summed, 0, staging, spanBytes, sumBytes);
    if (gathered) encoder.copyBufferToBuffer(gathered, 0, staging, spanBytes + sumBytes, tileBytes);
    // Behind the copy, so what a kernel sums into these is read exactly once
    for (const name of request.clear)
      encoder.clearBuffer(state, index(name) * cells * 4, cells * 4);
    this.device.queue.submit([encoder.finish()]);
    return this.mapCopy(staging, cells * count, sums.length, groups, first);
  }

  private async mapCopy(
    staging: GPUBuffer,
    spanValues: number,
    sumCount: number,
    groups: number,
    first: number,
  ): Promise<FieldReadback> {
    try {
      await staging.mapAsync(GPUMapMode.READ);
      const data = new Float32Array(staging.getMappedRange().slice(0));
      staging.unmap();
      const totals = new Float64Array(sumCount);
      const partials = data.subarray(spanValues, spanValues + sumCount * groups);
      for (let f = 0; f < sumCount; f++) {
        for (let g = 0; g < groups; g++) totals[f] += partials[f * groups + g];
      }
      return {
        state: data.subarray(0, spanValues),
        first,
        sums: totals,
        tiles: data.subarray(spanValues + sumCount * groups),
      };
    } finally {
      staging.destroy();
    }
  }

  // The tiles' values set into the state, submitted after the frame's other writes
  private scatter(
    owner: ReturnType<typeof instanceKey>,
    program: FieldProgram,
    cells: number,
    state: GPUBuffer,
    scatter: NonNullable<FieldJob['scatter']>,
  ): void {
    const values = this.tileValues(scatter);
    if (values === 0) return;
    if (scatter.values.length !== values) {
      throw new Error(
        `field tiles of ${program.id}: ${scatter.values.length} values for ${values} cells`,
      );
    }
    const encoder = this.device.createCommandEncoder({ label: `${program.id}_scatter` });
    const pass = encoder.beginComputePass();
    const packed = this.tileOp(owner, 'scatter', program, cells, state, pass, {
      tiles: scatter,
      fields: scatter.fields,
      values,
      workgroups: [Math.ceil(values / TILE_WORKGROUP), 1],
    });
    pass.end();
    this.device.queue.writeBuffer(packed, 0, scatter.values);
    this.device.queue.submit([encoder.finish()]);
  }

  private tileValues(tiles: FieldTiles): number {
    const [bx, by, bz] = tiles.size;
    return (tiles.corners.length / 3) * bx * by * bz * tiles.fields.length;
  }

  // One of tiles.wgsl's kernels over the state, its params and lists written ahead of the
  // submission that holds `pass`; returns its packed buffer
  private tileOp(
    owner: ReturnType<typeof instanceKey>,
    kernel: 'gather' | 'scatter' | 'reduce',
    program: FieldProgram,
    cells: number,
    state: GPUBuffer,
    pass: GPUComputePassEncoder,
    op: {
      tiles?: FieldTiles;
      fields: readonly string[];
      values: number;
      workgroups: [number, number];
    },
  ): GPUBuffer {
    const queue = this.device.queue;
    const buffer = (name: string, size: number, usage: number, type: BufferType) =>
      this.bufferManager.sizedBuffer(scoped(owner, `${kernel}_${name}`), {
        type,
        size: Math.max(16, size),
        usage,
      });
    const storage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
    const params = buffer(
      'params',
      TILE_PARAMS_BYTES,
      GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      BufferType.UNIFORM,
    );
    const tileCount = op.tiles ? op.tiles.corners.length / 3 : 0;
    const corners = buffer('corners', tileCount * 12, storage, BufferType.STORAGE);
    const fields = buffer('fields', op.fields.length * 4, storage, BufferType.STORAGE);
    const packed = buffer(
      'packed',
      op.values * 4,
      storage | GPUBufferUsage.COPY_SRC,
      BufferType.STORAGE,
    );
    const data = new ArrayBuffer(TILE_PARAMS_BYTES);
    const ints = new Int32Array(data);
    const uints = new Uint32Array(data);
    const grid = op.tiles?.grid ?? [cells, 1, 1];
    const size = op.tiles?.size ?? [1, 1, 1];
    ints.set(grid, 0);
    uints[3] = cells;
    ints.set(size, 4);
    uints[7] = tileCount;
    uints[8] = op.fields.length;
    uints[9] = op.workgroups[0];
    queue.writeBuffer(params, 0, data);
    if (op.tiles) queue.writeBuffer(corners, 0, op.tiles.corners);
    queue.writeBuffer(
      fields,
      0,
      Uint32Array.from(op.fields, (name) => {
        const at = program.fields.indexOf(name);
        if (at < 0) throw new Error(`field program ${program.id} has no field ${name}`);
        return at;
      }),
    );
    const id = scoped(owner, `${kernel}_bindGroup`);
    const bindGroup = this.bindGroupManager.createBindGroup(id, {
      layout: this.tilesBindGroupLayout(),
      entries: [params, state, corners, fields, packed].map((resource, binding) => ({
        binding,
        resource: { buffer: resource },
      })),
      label: id.id,
    });
    pass.setPipeline(this.pipelines.get(this.tileRequest(kernel)));
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(op.workgroups[0], op.workgroups[1]);
    return packed;
  }

  private tileRequest(kernel: string): ComputePipelineRequest {
    if (!this.shaderManager.hasShaderModule(TILES_SHADER)) {
      this.shaderManager.registerShaderModule(
        createComputeShaderModule(
          TILES_SHADER,
          TILES_WGSL,
          [],
          'Field simulations: their state moved in and out by tiles, and summed',
        ),
      );
    }
    return {
      key: `${TILES_SHADER}:${kernel}`,
      describe: () => ({
        label: `${TILES_SHADER}_${kernel}`,
        layout: this.device.createPipelineLayout({
          bindGroupLayouts: [this.tilesBindGroupLayout()],
        }),
        compute: { module: this.shaderManager.getShaderModule(TILES_SHADER), entryPoint: kernel },
      }),
    };
  }

  private tilesBindGroupLayout(): GPUBindGroupLayout {
    this.tilesLayout ??= this.device.createBindGroupLayout({
      label: 'field_tiles',
      entries: (
        ['uniform', 'storage', 'read-only-storage', 'read-only-storage', 'storage'] as const
      ).map((type, binding) => ({
        binding,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type },
      })),
    });
    return this.tilesLayout;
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
    let run = this.runs.get(program.id);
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
    this.runs.set(program.id, run);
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
