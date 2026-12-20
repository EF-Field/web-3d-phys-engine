import type { CameraData } from '../../../frame/types';
import { Inject, ServiceTokens } from '../../core/decorators';
import { GPUPassTimer } from '../../core/GPUPassTimer';
import { RenderPipelineCache, type RenderPipelineRequest } from '../../core/pipeline/PipelineCache';
import { DEPTH_OF_FIELD_SHADER } from '../../core/shaders/create';
import type { ShaderManager } from '../../core/shaders/ShaderManager';
import { WebGPUContext } from '../../core/WebGPUContext';
import { sceneSettings } from '../sceneSettings';
import { DEPTH_OF_FIELD_FLOATS, packDepthOfField } from './depthOfField';
import { sceneExposure } from '../autoExposure';

/** Both renderer-owned and recreated on resize. */
export interface DepthOfFieldTargets {
  /** The HDR scene color, blurred in place */
  getSceneColorTexture(): GPUTexture;
  /** The forward pass's depth-stencil texture, read through its depth aspect */
  getDepthTexture(): GPUTexture;
}

// Carries the circle's signed radius beside the color
const FIELD_FORMAT: GPUTextureFormat = 'rgba16float';

const STEPS = ['prefilter', 'gather', 'composite'] as const;
type Step = (typeof STEPS)[number];

interface FieldTextures {
  half: GPUTexture;
  far: GPUTexture;
  near: GPUTexture;
  groups: Record<Step, GPUBindGroup>;
}

/**
 * Blurs the scene off the camera's focus (passes/depth_of_field.wgsl), between the forward pass
 * and the bloom. Encodes nothing, and holds no textures, until a camera has a focus. What a
 * transparent draw covers is blurred by the depth of the opaque surface behind it.
 */
export class DepthOfFieldPass {
  private readonly pipelines = new RenderPipelineCache(() => this.device);
  private readonly layouts = new Map<Step, GPUBindGroupLayout>();
  private params?: GPUBuffer;
  private sampler?: GPUSampler;
  private textures?: FieldTextures;
  private texturesColor?: GPUTexture;
  private texturesDepth?: GPUTexture;
  private readonly paramsData = new Float32Array(DEPTH_OF_FIELD_FLOATS);

  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.WEBGPU_CONTEXT) private accessor context!: WebGPUContext;
  @Inject(ServiceTokens.SHADER_MANAGER) private accessor shaderManager!: ShaderManager;
  @Inject(ServiceTokens.GPU_PASS_TIMER) private accessor gpuPassTimer!: GPUPassTimer;

  constructor(private readonly targets: DepthOfFieldTargets) {}

  async preload(camera: CameraData): Promise<void> {
    if (!camera.focus) return;
    await Promise.all(STEPS.map((step) => this.pipelines.compile(this.pipelineRequest(step))));
  }

  execute(commandEncoder: GPUCommandEncoder, camera: CameraData): void {
    const color = this.targets.getSceneColorTexture();
    const halfHeight = Math.ceil(color.height / 2);
    if (!packDepthOfField(this.paramsData, camera, halfHeight, sceneExposure())) return;
    const { half, far, near, groups } = this.ensureTextures(color);
    this.device.queue.writeBuffer(this.params!, 0, this.paramsData);

    this.draw(commandEncoder, 'prefilter', groups, [half]);
    this.draw(commandEncoder, 'gather', groups, [far, near]);
    this.draw(commandEncoder, 'composite', groups, [color], 'load');
  }

  private draw(
    commandEncoder: GPUCommandEncoder,
    step: Step,
    groups: Record<Step, GPUBindGroup>,
    outputs: GPUTexture[],
    loadOp: GPULoadOp = 'clear',
  ): void {
    const pass = commandEncoder.beginRenderPass({
      label: `depth_of_field_${step}_pass`,
      timestampWrites: this.gpuPassTimer.timestampWrites(commandEncoder, 'depthOfField'),
      colorAttachments: outputs.map((output) => ({
        view: output.createView(),
        loadOp,
        storeOp: 'store' as const,
      })),
    });
    pass.setPipeline(this.pipelines.get(this.pipelineRequest(step)));
    pass.setBindGroup(0, groups[step]);
    pass.draw(3);
    pass.end();
  }

  // Rebuilt when the scene targets are (on resize)
  private ensureTextures(color: GPUTexture): FieldTextures {
    const depth = this.targets.getDepthTexture();
    if (this.textures && this.texturesColor === color && this.texturesDepth === depth) {
      return this.textures;
    }
    if (this.textures) {
      for (const texture of [this.textures.half, this.textures.far, this.textures.near]) {
        texture.destroy();
      }
    }
    this.params ??= this.device.createBuffer({
      label: 'depth_of_field_params',
      size: this.paramsData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.sampler ??= this.device.createSampler({
      label: 'depth_of_field_linear_clamp',
      magFilter: 'linear',
      minFilter: 'linear',
    });
    const make = (name: string) =>
      this.device.createTexture({
        label: `depth_of_field_${name}`,
        size: [Math.ceil(color.width / 2), Math.ceil(color.height / 2)],
        format: FIELD_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
    const half = make('half');
    const far = make('far');
    const near = make('near');
    const depthView = depth.createView({ aspect: 'depth-only' });
    const params = { binding: 0, resource: { buffer: this.params } };
    const group = (step: Step, entries: GPUBindGroupEntry[]) =>
      this.device.createBindGroup({
        label: `depth_of_field_${step}_bind_group`,
        layout: this.ensureLayout(step),
        entries: [params, ...entries],
      });
    this.textures = {
      half,
      far,
      near,
      groups: {
        prefilter: group('prefilter', [
          { binding: 1, resource: color.createView() },
          { binding: 2, resource: depthView },
        ]),
        gather: group('gather', [{ binding: 3, resource: half.createView() }]),
        composite: group('composite', [
          { binding: 2, resource: depthView },
          { binding: 4, resource: far.createView() },
          { binding: 5, resource: near.createView() },
          { binding: 6, resource: this.sampler },
        ]),
      },
    };
    this.texturesColor = color;
    this.texturesDepth = depth;
    return this.textures;
  }

  private ensureLayout(step: Step): GPUBindGroupLayout {
    let layout = this.layouts.get(step);
    if (!layout) {
      const visibility = GPUShaderStage.FRAGMENT;
      const texture = (binding: number, sampleType: GPUTextureSampleType) => ({
        binding,
        visibility,
        texture: { sampleType },
      });
      const entries: Record<Step, GPUBindGroupLayoutEntry[]> = {
        prefilter: [texture(1, 'float'), texture(2, 'depth')],
        gather: [texture(3, 'float')],
        composite: [
          texture(2, 'depth'),
          texture(4, 'float'),
          texture(5, 'float'),
          { binding: 6, visibility, sampler: { type: 'filtering' } },
        ],
      };
      layout = this.device.createBindGroupLayout({
        label: `depth_of_field_${step}_bind_group_layout`,
        entries: [{ binding: 0, visibility, buffer: { type: 'uniform' } }, ...entries[step]],
      });
      this.layouts.set(step, layout);
    }
    return layout;
  }

  private pipelineRequest(step: Step): RenderPipelineRequest {
    return {
      key: step,
      describe: () => {
        const module = this.shaderManager.getShaderModule(DEPTH_OF_FIELD_SHADER);
        const targets: Record<Step, GPUColorTargetState[]> = {
          prefilter: [{ format: FIELD_FORMAT }],
          gather: [{ format: FIELD_FORMAT }, { format: FIELD_FORMAT }],
          composite: [
            {
              format: this.context.getSceneColorFormat(),
              // The blurred share laid over the scene; the target's alpha kept
              blend: {
                color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
              },
            },
          ],
        };
        return {
          label: `depth_of_field_${step}_pipeline`,
          layout: this.device.createPipelineLayout({
            label: `depth_of_field_${step}_pipeline_layout`,
            bindGroupLayouts: [this.ensureLayout(step)],
          }),
          vertex: { module, entryPoint: 'vs_main' },
          fragment: { module, entryPoint: `fs_${step}`, targets: targets[step] },
          primitive: { topology: 'triangle-list' },
        };
      },
    };
  }
}
