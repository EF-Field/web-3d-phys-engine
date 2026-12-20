import captureShader from '../../core/shaders/passes/capture.wgsl';
import { Inject, ServiceTokens } from '../../core/decorators';
import { GPUPassTimer } from '../../core/GPUPassTimer';
import type { CaptureBackground, CapturedFrame } from '../../../frame/capture';

const CAPTURE_FORMAT: GPUTextureFormat = 'rgba8unorm';
const BYTES_PER_PIXEL = 4;
// copyTextureToBuffer's bytesPerRow must be a multiple of this (WebGPU spec, GPUImageCopyBuffer)
const ROW_ALIGNMENT = 256;

const MODE: Record<CaptureBackground['kind'], number> = { scene: 0, transparent: 1, key: 2 };

/** A copy of the captured picture encoded into a frame; read once that frame is submitted. */
export class CaptureReadback {
  constructor(
    private readonly buffer: GPUBuffer,
    private readonly width: number,
    private readonly height: number,
    private readonly bytesPerRow: number,
  ) {}

  async read(): Promise<CapturedFrame> {
    try {
      await this.buffer.mapAsync(GPUMapMode.READ);
      const padded = new Uint8Array(this.buffer.getMappedRange());
      const rowBytes = this.width * BYTES_PER_PIXEL;
      const data = new Uint8Array(rowBytes * this.height);
      for (let row = 0; row < this.height; row++) {
        const start = row * this.bytesPerRow;
        data.set(padded.subarray(start, start + rowBytes), row * rowBytes);
      }
      return { width: this.width, height: this.height, data };
    } finally {
      this.buffer.destroy();
    }
  }
}

/**
 * Makes the picture a capture asks for out of the end of the post chain (passes/capture.wgsl):
 * the frame as it is, its foreground with a straight alpha, or that foreground over a key colour.
 * The result is what the presenting blit shows, so the viewport previews the export, and what a
 * capture reads back. Renderer-private, built the same way as BlitPass.
 */
export class CapturePass {
  private pipeline?: GPURenderPipeline;
  private bindGroupLayout?: GPUBindGroupLayout;
  private paramsBuffer?: GPUBuffer;
  private output?: GPUTexture;
  private bindGroup?: GPUBindGroup;
  private bindGroupInput?: GPUTexture;
  private readonly paramsData = new Float32Array(8);

  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.GPU_PASS_TIMER) private accessor gpuPassTimer!: GPUPassTimer;

  execute(
    commandEncoder: GPUCommandEncoder,
    input: GPUTexture,
    background: CaptureBackground,
  ): GPUTexture {
    const pipeline = this.ensurePipeline();
    const output = this.ensureOutput(input);
    this.paramsData.fill(0);
    this.paramsData[0] = MODE[background.kind];
    if (background.kind === 'key') this.paramsData.set(background.color, 4);
    this.device.queue.writeBuffer(this.paramsBuffer!, 0, this.paramsData);

    const renderPass = commandEncoder.beginRenderPass({
      label: 'capture_pass',
      timestampWrites: this.gpuPassTimer.timestampWrites(commandEncoder, 'capture'),
      colorAttachments: [
        { view: output.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] },
      ],
    });
    renderPass.setPipeline(pipeline);
    renderPass.setBindGroup(0, this.ensureBindGroup(input));
    renderPass.draw(3);
    renderPass.end();
    return output;
  }

  /** Copies the picture `execute` made into a buffer of its own, readable once submitted. */
  copyOut(commandEncoder: GPUCommandEncoder, picture: GPUTexture): CaptureReadback {
    const { width, height } = picture;
    const bytesPerRow = Math.ceil((width * BYTES_PER_PIXEL) / ROW_ALIGNMENT) * ROW_ALIGNMENT;
    const buffer = this.device.createBuffer({
      label: 'capture_readback',
      size: bytesPerRow * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    commandEncoder.copyTextureToBuffer(
      { texture: picture },
      { buffer, bytesPerRow, rowsPerImage: height },
      { width, height },
    );
    return new CaptureReadback(buffer, width, height, bytesPerRow);
  }

  private ensureOutput(input: GPUTexture): GPUTexture {
    if (!this.output || this.output.width !== input.width || this.output.height !== input.height) {
      this.output?.destroy();
      this.output = this.device.createTexture({
        label: 'capture_output',
        size: { width: input.width, height: input.height },
        format: CAPTURE_FORMAT,
        usage:
          GPUTextureUsage.RENDER_ATTACHMENT |
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_SRC,
      });
    }
    return this.output;
  }

  private ensurePipeline(): GPURenderPipeline {
    if (this.pipeline) return this.pipeline;
    const module = this.device.createShaderModule({ label: 'capture_shader', code: captureShader });
    this.bindGroupLayout = this.device.createBindGroupLayout({
      label: 'capture_bind_group_layout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    this.paramsBuffer = this.device.createBuffer({
      label: 'capture_params',
      size: this.paramsData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.pipeline = this.device.createRenderPipeline({
      label: 'capture_pipeline',
      layout: this.device.createPipelineLayout({
        label: 'capture_pipeline_layout',
        bindGroupLayouts: [this.bindGroupLayout],
      }),
      vertex: { module, entryPoint: 'vs_main' },
      fragment: { module, entryPoint: 'fs_main', targets: [{ format: CAPTURE_FORMAT }] },
      primitive: { topology: 'triangle-list' },
    });
    return this.pipeline;
  }

  private ensureBindGroup(input: GPUTexture): GPUBindGroup {
    if (this.bindGroup && this.bindGroupInput === input) return this.bindGroup;
    this.bindGroup = this.device.createBindGroup({
      label: 'capture_bind_group',
      layout: this.bindGroupLayout!,
      entries: [
        { binding: 0, resource: input.createView() },
        { binding: 1, resource: { buffer: this.paramsBuffer! } },
      ],
    });
    this.bindGroupInput = input;
    return this.bindGroup;
  }
}
