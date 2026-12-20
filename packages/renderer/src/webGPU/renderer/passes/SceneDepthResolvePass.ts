import sceneDepthResolveShader from '../../core/shaders/passes/scene_depth_resolve.wgsl';
import { Inject, ServiceTokens } from '../../core/decorators';
import { RenderPipelineCache, RenderPipelineRequest } from '../../core/pipeline/PipelineCache';
import { GPUPassTimer } from '../../core/GPUPassTimer';
import { WebGPUContext } from '../../core/WebGPUContext';
import { SCENE_DEPTH_CLEAR } from '../../../frame/sceneDepth';

export interface SceneDepthResolveTargets {
  /** The forward pass's depth-stencil texture, read through its depth aspect */
  getForwardDepthTexture(): GPUTexture;
  /** The scene depth the shading frame group binds as `scene_depth` */
  getSceneDepthView(): GPUTextureView;
}

/**
 * Replaces the scene depth with the forward target's whole opaque depth, between the forward
 * pass's opaque and transparent walks. Before it, the scene depth holds what the depth prepass
 * drew (the characters' opaque surfaces, which their rim and outline read); after it, every
 * opaque surface — the floor and the scene included — which the transparents' soft fades and
 * the decals, reconstructing the surface they project onto, read. A render pass of its own:
 * the forward target cannot be sampled while it is attached.
 */
export class SceneDepthResolvePass {
  private readonly pipelines = new RenderPipelineCache(() => this.device);
  private module?: GPUShaderModule;
  private layout?: GPUBindGroupLayout;
  private bindGroup?: GPUBindGroup;
  private bindGroupSource?: GPUTexture;

  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.WEBGPU_CONTEXT) private accessor context!: WebGPUContext;
  @Inject(ServiceTokens.GPU_PASS_TIMER) private accessor gpuPassTimer!: GPUPassTimer;

  constructor(private readonly targets: SceneDepthResolveTargets) {}

  async preload(): Promise<void> {
    await this.pipelines.compile(this.pipelineRequest());
  }

  encode(commandEncoder: GPUCommandEncoder): void {
    const pass = commandEncoder.beginRenderPass({
      label: 'scene_depth_resolve_pass',
      timestampWrites: this.gpuPassTimer.timestampWrites(commandEncoder, 'sceneDepth'),
      colorAttachments: [],
      depthStencilAttachment: {
        view: this.targets.getSceneDepthView(),
        depthClearValue: SCENE_DEPTH_CLEAR,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });
    pass.setPipeline(this.pipelines.get(this.pipelineRequest()));
    pass.setBindGroup(0, this.getBindGroup());
    pass.draw(3);
    pass.end();
  }

  // Rebuilt when the forward target is (on resize)
  private getBindGroup(): GPUBindGroup {
    const source = this.targets.getForwardDepthTexture();
    if (!this.bindGroup || this.bindGroupSource !== source) {
      this.bindGroup = this.device.createBindGroup({
        label: 'scene_depth_resolve_bind_group',
        layout: this.getLayout(),
        entries: [{ binding: 0, resource: source.createView({ aspect: 'depth-only' }) }],
      });
      this.bindGroupSource = source;
    }
    return this.bindGroup;
  }

  private getLayout(): GPUBindGroupLayout {
    this.layout ??= this.device.createBindGroupLayout({
      label: 'scene_depth_resolve_layout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
      ],
    });
    return this.layout;
  }

  private pipelineRequest(): RenderPipelineRequest {
    return {
      key: 'scene_depth_resolve',
      describe: () => {
        this.module ??= this.device.createShaderModule({
          label: 'scene_depth_resolve',
          code: sceneDepthResolveShader,
        });
        return {
          label: 'scene_depth_resolve_pipeline',
          layout: this.device.createPipelineLayout({
            label: 'scene_depth_resolve_pipeline_layout',
            bindGroupLayouts: [this.getLayout()],
          }),
          vertex: { module: this.module, entryPoint: 'vs_main' },
          fragment: { module: this.module, entryPoint: 'fs_main', targets: [] },
          primitive: { topology: 'triangle-list' },
          depthStencil: {
            format: this.context.getPrepassDepthFormat(),
            depthWriteEnabled: true,
            depthCompare: 'always',
          },
        };
      },
    };
  }
}
