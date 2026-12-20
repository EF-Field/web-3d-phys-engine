import { Inject, ServiceTokens } from '../../core/decorators';
import { GPUPassTimer } from '../../core/GPUPassTimer';
import {
  ComputePipelineCache,
  type ComputePipelineRequest,
} from '../../core/pipeline/PipelineCache';
import { EXPOSURE_METER_SHADER } from '../../core/shaders/create';
import type { ShaderManager } from '../../core/shaders/ShaderManager';
import { autoExposure, EXPOSURE_METER_RANGE, meteredStops } from '../autoExposure';

/** Both renderer-owned and recreated on resize. */
export interface ExposureMeterTargets {
  getSceneColorTexture(): GPUTexture;
  /** The forward pass's depth-stencil, whose stencil marks the characters */
  getDepthTexture(): GPUTexture;
}

// One pixel of each block this wide is metered
const STRIDE = 4;
const HISTOGRAM_BYTES = EXPOSURE_METER_RANGE.bins * 4;
// Histograms on their way back: a frame's is read a frame or two later, never waited for
const READBACKS = 3;
const STEPS = ['cs_clear', 'cs_histogram'] as const;

/**
 * Meters the characters the forward pass drew for the auto exposure (compute/exposure_meter.wgsl),
 * and reads the histogram back into `autoExposure.metered`. Runs only while an auto exposure is
 * in force.
 */
export class ExposureMeterPass {
  private readonly pipelines = new ComputePipelineCache(() => this.device);
  private layout?: GPUBindGroupLayout;
  private params?: GPUBuffer;
  private histogram?: GPUBuffer;
  private readonly free: GPUBuffer[] = [];
  private pending?: GPUBuffer;
  private group?: GPUBindGroup;
  private groupColor?: GPUTexture;
  private groupDepth?: GPUTexture;

  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.SHADER_MANAGER) private accessor shaderManager!: ShaderManager;
  @Inject(ServiceTokens.GPU_PASS_TIMER) private accessor gpuPassTimer!: GPUPassTimer;

  constructor(private readonly targets: ExposureMeterTargets) {}

  execute(commandEncoder: GPUCommandEncoder): void {
    if (!autoExposure.settings) {
      autoExposure.metered = undefined;
      return;
    }
    const readback = this.free.pop() ?? this.createReadback();
    if (!readback) return;
    const color = this.targets.getSceneColorTexture();
    const pass = commandEncoder.beginComputePass({
      label: 'exposure_meter',
      timestampWrites: this.gpuPassTimer.timestampWrites(commandEncoder, 'exposureMeter'),
    });
    pass.setBindGroup(0, this.bindGroup(color));
    pass.setPipeline(this.pipelines.get(this.request('cs_clear')));
    pass.dispatchWorkgroups(1);
    pass.setPipeline(this.pipelines.get(this.request('cs_histogram')));
    pass.dispatchWorkgroups(
      Math.ceil(color.width / STRIDE / 8),
      Math.ceil(color.height / STRIDE / 8),
    );
    pass.end();
    commandEncoder.copyBufferToBuffer(this.histogram!, 0, readback, 0, HISTOGRAM_BYTES);
    this.pending = readback;
  }

  /** Reads back the histogram `execute` recorded. After the frame is submitted. */
  collect(): void {
    const readback = this.pending;
    this.pending = undefined;
    if (!readback) return;
    void readback.mapAsync(GPUMapMode.READ).then(
      () => {
        const counts = new Uint32Array(readback.getMappedRange());
        const { settings } = autoExposure;
        if (settings) autoExposure.metered = meteredStops(counts, settings.ignored);
        readback.unmap();
        this.free.push(readback);
      },
      // The device was lost or the buffer destroyed; nothing to give back
      () => {},
    );
  }

  // At most READBACKS in flight: a frame that finds none free meters nothing
  private readbacks = 0;
  private createReadback(): GPUBuffer | undefined {
    if (this.readbacks >= READBACKS) return undefined;
    this.readbacks++;
    return this.device.createBuffer({
      label: 'exposure_meter_readback',
      size: HISTOGRAM_BYTES,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
  }

  // Rebuilt when the scene targets are (on resize)
  private bindGroup(color: GPUTexture): GPUBindGroup {
    const depth = this.targets.getDepthTexture();
    if (this.group && this.groupColor === color && this.groupDepth === depth) return this.group;
    if (!this.params) {
      const { firstStop, binsPerStop } = EXPOSURE_METER_RANGE;
      const data = new ArrayBuffer(16);
      new Float32Array(data, 0, 2).set([firstStop, binsPerStop]);
      new Uint32Array(data, 8, 2).set([STRIDE, 0]);
      this.params = this.device.createBuffer({
        label: 'exposure_meter_params',
        size: data.byteLength,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.device.queue.writeBuffer(this.params, 0, data);
    }
    this.histogram ??= this.device.createBuffer({
      label: 'exposure_meter_histogram',
      size: HISTOGRAM_BYTES,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    this.group = this.device.createBindGroup({
      label: 'exposure_meter_bind_group',
      layout: this.ensureLayout(),
      entries: [
        { binding: 0, resource: { buffer: this.params } },
        { binding: 1, resource: color.createView() },
        { binding: 2, resource: depth.createView({ aspect: 'stencil-only' }) },
        { binding: 3, resource: { buffer: this.histogram } },
      ],
    });
    this.groupColor = color;
    this.groupDepth = depth;
    return this.group;
  }

  private ensureLayout(): GPUBindGroupLayout {
    const visibility = GPUShaderStage.COMPUTE;
    this.layout ??= this.device.createBindGroupLayout({
      label: 'exposure_meter_bind_group_layout',
      entries: [
        { binding: 0, visibility, buffer: { type: 'uniform' } },
        { binding: 1, visibility, texture: { sampleType: 'unfilterable-float' } },
        { binding: 2, visibility, texture: { sampleType: 'uint' } },
        { binding: 3, visibility, buffer: { type: 'storage' } },
      ],
    });
    return this.layout;
  }

  private request(entryPoint: (typeof STEPS)[number]): ComputePipelineRequest {
    return {
      key: entryPoint,
      describe: () => ({
        label: `exposure_meter_${entryPoint}`,
        layout: this.device.createPipelineLayout({
          label: 'exposure_meter_pipeline_layout',
          bindGroupLayouts: [this.ensureLayout()],
        }),
        compute: {
          module: this.shaderManager.getShaderModule(EXPOSURE_METER_SHADER),
          entryPoint,
        },
      }),
    };
  }
}
