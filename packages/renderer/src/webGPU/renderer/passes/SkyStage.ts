import { mat4 } from 'gl-matrix';
import type { CameraData } from '../../../frame/types';
import { BindGroupManager } from '../../core/BindGroupManager';
import { Inject, ServiceTokens } from '../../core/decorators';
import { RenderPipelineCache, RenderPipelineRequest } from '../../core/pipeline/PipelineCache';
import { getOrCreateShadingFrameBindGroupLayout } from '../../core/shadingResources';
import { SKY_SHADER_ID } from '../../core/shaders/create';
import { ShaderManager } from '../../core/shaders/ShaderManager';
import { WebGPUContext } from '../../core/WebGPUContext';
import {
  ATMOSPHERE_FLOATS,
  effectiveEnvironmentSource,
  packAtmosphere,
  sceneEnvironment,
} from '../sceneEnvironment';
import { sceneSettings } from '../sceneSettings';
import type { CloudStage } from './CloudStage';
import type { EnvironmentBakePass } from './EnvironmentBakePass';
import { sceneDepthCompare } from '../../../frame/sceneDepth';

// struct SkyUniforms: the inverse view-projection, the mode, the atmosphere
const SKY_UNIFORM_FLOATS = 16 + 4 + ATMOSPHERE_FLOATS;

/**
 * The environment behind the scene (sceneEnvironment.background): a fullscreen draw at the far
 * plane after the opaque walks, covering what they left at the clear depth. It shows what the
 * bake lit the scene with — the atmosphere's sky-view table the bake filled, with the sun's
 * disc added per pixel, or the bake's source cubemap of the HDRI — through the shading frame group's environment rotation
 * and level, so it holds no copy of the environment and follows every change of it.
 */
export class SkyStage {
  private readonly pipelines = new RenderPipelineCache(() => this.device);
  private readonly uniforms = new Float32Array(SKY_UNIFORM_FLOATS);
  private uniformBuffer?: GPUBuffer;
  private bindGroup?: GPUBindGroup;
  private layout?: GPUBindGroupLayout;
  // Groups 1 and 2 hold nothing, but a pipeline's every group must be bound
  private emptyLayout?: GPUBindGroupLayout;
  private emptyGroup?: GPUBindGroup;

  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.WEBGPU_CONTEXT) private accessor context!: WebGPUContext;
  @Inject(ServiceTokens.SHADER_MANAGER) private accessor shaderManager!: ShaderManager;
  @Inject(ServiceTokens.BIND_GROUP_MANAGER) private accessor bindGroupManager!: BindGroupManager;

  // The cloud map the bind group was built with: the cloud stage replaces it on a resize
  private cloudView?: GPUTextureView;

  constructor(
    private readonly environment: EnvironmentBakePass,
    private readonly clouds: CloudStage,
  ) {}

  /** Encode the sky; the caller's encode-state cache is invalid afterwards. */
  encode(
    renderPass: GPURenderPassEncoder,
    camera: CameraData,
    shadingFrameBindGroup: GPUBindGroup,
  ): void {
    if (!sceneEnvironment.background) return;
    const pipeline = this.pipelines.get(this.pipelineRequest());
    mat4.invert(this.uniforms.subarray(0, 16), camera.viewProjectionMatrix);
    const procedural = effectiveEnvironmentSource() === 'procedural';
    this.uniforms[16] = procedural ? 1 : 0;
    this.uniforms[17] = procedural && this.clouds.visible() ? 1 : 0;
    this.uniforms[18] = sceneEnvironment.endlessHorizon ? 1 : 0;
    if (procedural) {
      packAtmosphere(
        sceneEnvironment.atmosphere,
        sceneSettings.lightDirection,
        this.uniforms.subarray(20),
      );
    }
    this.device.queue.writeBuffer(this.ensureBindGroup(), 0, this.uniforms);
    renderPass.setPipeline(pipeline);
    renderPass.setBindGroup(0, this.bindGroup!);
    this.emptyGroup ??= this.device.createBindGroup({
      label: 'sky_empty',
      layout: this.emptyBindGroupLayout(),
      entries: [],
    });
    renderPass.setBindGroup(1, this.emptyGroup);
    renderPass.setBindGroup(2, this.emptyGroup);
    renderPass.setBindGroup(3, shadingFrameBindGroup);
    renderPass.draw(3);
  }

  // The bake pass allocates its source cubemap and the atmosphere's tables once, so the group is
  // rebuilt only for a new cloud map
  private ensureBindGroup(): GPUBuffer {
    this.uniformBuffer ??= this.device.createBuffer({
      label: 'sky_uniforms',
      size: SKY_UNIFORM_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const cloudView = this.clouds.getView();
    if (cloudView !== this.cloudView) {
      this.cloudView = cloudView;
      this.bindGroup = this.device.createBindGroup({
        label: 'sky_bind_group',
        layout: this.skyLayout(),
        entries: [
          { binding: 0, resource: { buffer: this.uniformBuffer } },
          { binding: 1, resource: this.environment.getSourceView() },
          { binding: 2, resource: this.environment.atmosphere.getSkyView() },
          { binding: 3, resource: this.environment.atmosphere.getTransmittance() },
          { binding: 4, resource: this.environment.atmosphere.getSampler() },
          { binding: 5, resource: cloudView },
        ],
      });
    }
    return this.uniformBuffer;
  }

  private skyLayout(): GPUBindGroupLayout {
    this.layout ??= this.device.createBindGroupLayout({
      label: 'sky_bind_group_layout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float', viewDimension: 'cube' },
        },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      ],
    });
    return this.layout;
  }

  private emptyBindGroupLayout(): GPUBindGroupLayout {
    this.emptyLayout ??= this.device.createBindGroupLayout({ label: 'sky_empty', entries: [] });
    return this.emptyLayout;
  }

  private pipelineRequest(): RenderPipelineRequest {
    return {
      key: 'sky',
      describe: () => {
        const module = this.shaderManager.getShaderModule(SKY_SHADER_ID);
        const empty = this.emptyBindGroupLayout();
        return {
          label: 'sky_pipeline',
          layout: this.device.createPipelineLayout({
            label: 'sky_pipeline_layout',
            bindGroupLayouts: [
              this.skyLayout(),
              empty,
              empty,
              getOrCreateShadingFrameBindGroupLayout(this.bindGroupManager),
            ],
          }),
          vertex: { module, entryPoint: 'vs_main' },
          fragment: {
            module,
            entryPoint: 'fs_main',
            targets: [{ format: this.context.getSceneColorFormat() }],
          },
          primitive: { topology: 'triangle-list' },
          // Only where the opaque walks left the clear depth; nothing is written, so the
          // transparents still test against the scene alone
          depthStencil: {
            format: this.context.getDepthStencilFormat(),
            depthWriteEnabled: false,
            depthCompare: sceneDepthCompare('less-equal'),
            stencilWriteMask: 0,
          },
        };
      },
    };
  }
}
