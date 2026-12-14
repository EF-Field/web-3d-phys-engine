import upscaleShader from '../../core/shaders/passes/upscale.wgsl';
import { Inject, ServiceTokens } from '../../core/decorators';
import { GPUPassTimer } from '../../core/GPUPassTimer';

/**
 * Resamples the post chain's LDR image, drawn at the render resolution, to the presentation
 * size (passes/upscale.wgsl) when the two differ. Renderer-private, built the same way as
 * SharpenPass.
 */
export class UpscalePass {
  private pipeline?: GPURenderPipeline;
  private bindGroupLayout?: GPUBindGroupLayout;
  private sampler?: GPUSampler;
  private output?: GPUTexture;
  private bindGroup?: GPUBindGroup;
  private bindGroupInput?: GPUTexture;

  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.GPU_PASS_TIMER) private accessor gpuPassTimer!: GPUPassTimer;

  execute(
    commandEncoder: GPUCommandEncoder,
    input: GPUTexture,
    width: number,
    height: number,
  ): GPUTexture {
    const pipeline = this.ensurePipeline();
    const output = this.ensureOutput(width, height);
    const renderPass = commandEncoder.beginRenderPass({
      label: 'upscale_pass',
      timestampWrites: this.gpuPassTimer.timestampWrites(commandEncoder, 'upscale'),
      colorAttachments: [
        { view: output.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] },
      ],
    });
    renderPass.setPipeline(pipeline);
    renderPass.setBindGroup(0, this.ensureBindGroup(input));
    renderPass.draw(3);
    renderPass.end();
    return output;
  }

  private ensureOutput(width: number, height: number): GPUTexture {
    if (!this.output || this.output.width !== width || this.output.height !== height) {
      this.output?.destroy();
      this.output = this.device.createTexture({
        label: 'upscaleOutput',
        size: [width, height],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
    }
    return this.output;
  }

  private ensurePipeline(): GPURenderPipeline {
    if (this.pipeline) {
      return this.pipeline;
    }
    const module = this.device.createShaderModule({ label: 'upscale_shader', code: upscaleShader });
    this.bindGroupLayout = this.device.createBindGroupLayout({
      label: 'upscale_bind_group_layout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    this.sampler = this.device.createSampler({
      label: 'upscale_sampler',
      magFilter: 'linear',
      minFilter: 'linear',
    });
    this.pipeline = this.device.createRenderPipeline({
      label: 'upscale_pipeline',
      layout: this.device.createPipelineLayout({
        label: 'upscale_pipeline_layout',
        bindGroupLayouts: [this.bindGroupLayout],
      }),
      vertex: { module, entryPoint: 'vs_main' },
      fragment: { module, entryPoint: 'fs_main', targets: [{ format: 'rgba8unorm' }] },
      primitive: { topology: 'triangle-list' },
    });
    return this.pipeline;
  }

  private ensureBindGroup(input: GPUTexture): GPUBindGroup {
    if (this.bindGroup && this.bindGroupInput === input) {
      return this.bindGroup;
    }
    this.bindGroup = this.device.createBindGroup({
      label: 'upscale_bind_group',
      layout: this.bindGroupLayout!,
      entries: [
        { binding: 0, resource: input.createView() },
        { binding: 1, resource: this.sampler! },
      ],
    });
    this.bindGroupInput = input;
    return this.bindGroup;
  }
}
