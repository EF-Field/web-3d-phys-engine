import type { ScreenCover } from '../../../frame/types';
import { Inject, ServiceTokens } from '../../core/decorators';
import { GPUPassTimer } from '../../core/GPUPassTimer';
import { RenderPipelineCache, type RenderPipelineRequest } from '../../core/pipeline/PipelineCache';
import { SCREEN_COVER_SHADER } from '../../core/shaders/create';
import type { ShaderManager } from '../../core/shaders/ShaderManager';
import { packScreenCover, SCREEN_COVER_FLOATS } from './screenCover';

/**
 * Lays a cutscene's fade and bars over the finished picture (passes/screen_cover.wgsl), after
 * every stage that works on it: anti-aliasing history and sharpening never see them. Encodes
 * nothing while there is nothing to lay.
 */
export class ScreenCoverPass {
  private readonly pipelines = new RenderPipelineCache(() => this.device);
  private layout?: GPUBindGroupLayout;
  private params?: GPUBuffer;
  private bindGroup?: GPUBindGroup;
  private readonly paramsData = new Float32Array(SCREEN_COVER_FLOATS);

  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.SHADER_MANAGER) private accessor shaderManager!: ShaderManager;
  @Inject(ServiceTokens.GPU_PASS_TIMER) private accessor gpuPassTimer!: GPUPassTimer;

  async preload(cover: ScreenCover | undefined, format: GPUTextureFormat): Promise<void> {
    if (cover) await this.pipelines.compile(this.pipelineRequest(format));
  }

  /** Lays `cover` over `output`, which holds the finished picture. */
  execute(
    commandEncoder: GPUCommandEncoder,
    cover: ScreenCover | undefined,
    output: GPUTexture,
  ): void {
    if (!cover) return;
    if (!packScreenCover(this.paramsData, cover, output.width, output.height)) return;
    const pipeline = this.pipelines.get(this.pipelineRequest(output.format));
    const bindGroup = this.ensureBindGroup();
    this.device.queue.writeBuffer(this.params!, 0, this.paramsData);

    const pass = commandEncoder.beginRenderPass({
      label: 'screen_cover_pass',
      timestampWrites: this.gpuPassTimer.timestampWrites(commandEncoder, 'screenCover'),
      colorAttachments: [{ view: output.createView(), loadOp: 'load', storeOp: 'store' }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3);
    pass.end();
  }

  private ensureBindGroup(): GPUBindGroup {
    this.params ??= this.device.createBuffer({
      label: 'screen_cover_params',
      size: this.paramsData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.bindGroup ??= this.device.createBindGroup({
      label: 'screen_cover_bind_group',
      layout: this.ensureLayout(),
      entries: [{ binding: 0, resource: { buffer: this.params } }],
    });
    return this.bindGroup;
  }

  private ensureLayout(): GPUBindGroupLayout {
    this.layout ??= this.device.createBindGroupLayout({
      label: 'screen_cover_bind_group_layout',
      entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }],
    });
    return this.layout;
  }

  private pipelineRequest(format: GPUTextureFormat): RenderPipelineRequest {
    return {
      key: `screen_cover_${format}`,
      describe: () => {
        const module = this.shaderManager.getShaderModule(SCREEN_COVER_SHADER);
        return {
          label: 'screen_cover_pipeline',
          layout: this.device.createPipelineLayout({
            label: 'screen_cover_pipeline_layout',
            bindGroupLayouts: [this.ensureLayout()],
          }),
          vertex: { module, entryPoint: 'vs_main' },
          fragment: {
            module,
            entryPoint: 'fs_main',
            targets: [
              {
                format,
                blend: {
                  color: {
                    srcFactor: 'src-alpha',
                    dstFactor: 'one-minus-src-alpha',
                    operation: 'add',
                  },
                  alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
                },
              },
            ],
          },
          primitive: { topology: 'triangle-list' },
        };
      },
    };
  }
}
