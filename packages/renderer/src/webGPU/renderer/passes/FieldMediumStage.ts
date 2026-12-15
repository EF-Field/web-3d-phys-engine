import { mat4 } from 'gl-matrix';
import type { FieldMedium } from '../../../frame/fields';
import type { CameraData } from '../../../frame/types';
import { BindGroupManager } from '../../core/BindGroupManager';
import { Inject, ServiceTokens } from '../../core/decorators';
import { GPUPassTimer } from '../../core/GPUPassTimer';
import { RenderPipelineCache, RenderPipelineRequest } from '../../core/pipeline/PipelineCache';
import { getOrCreateShadingFrameBindGroupLayout } from '../../core/shadingResources';
import {
  FIELD_MEDIUM_COMPOSITE_SHADER,
  FIELD_MEDIUM_LIGHT_SHADER,
  FIELD_MEDIUM_SHADER,
  FIELD_MEDIUM_VOLUME_SHADER,
} from '../../core/shaders/create';
import { ShaderManager } from '../../core/shaders/ShaderManager';
import { WebGPUContext } from '../../core/WebGPUContext';
import type { FieldStage } from '../compute/fields/FieldStage';
import { sceneSettings } from '../sceneSettings';
import type { CloudNoise, CloudNoiseTextures } from './CloudNoise';

// struct FieldMedium: the matrix, then seven rows of four
const UNIFORM_BYTES = (16 + 7 * 4) * 4;
// compute/field_medium_volume.wgsl NO_FIELD
const NO_FIELD = 0xffffffff;
const MARCH_FORMAT: GPUTextureFormat = 'rgba16float';
// The march's target against the scene's: the medium is smooth, its edges the depth's
const MARCH_SCALE = 0.5;

// One medium as the stage draws it, and what its resources were built on
interface MediumDraw {
  uniforms: GPUBuffer;
  state?: GPUBuffer;
  volume?: GPUTexture;
  volumeGroup?: GPUBindGroup;
  light?: GPUTexture;
  lightGroup?: GPUBindGroup;
  march?: GPUTexture;
  marchGroup?: GPUBindGroup;
  compositeGroup?: GPUBindGroup;
  size: [number, number, number];
}

/**
 * The frame's field media (FrameData.media): matter suspended in a field simulation's cells and
 * in the layer of air around the grid, laid over the opaque scene. Each frame a medium's cells
 * are copied from the simulation's GPU state (as the frame's compute steps leave it) into a
 * volume the march filters (shaders/compute/field_medium_volume.wgsl) and the depth of matter
 * over each toward the light worked out (shaders/compute/field_medium_light.wgsl); the march runs at
 * MARCH_SCALE of the scene's resolution (shaders/passes/field_medium.wgsl), once the scene
 * depth holds the opaque scene, and its result is laid over the scene
 * (shaders/passes/field_medium_composite.wgsl). A medium whose simulation has no state yet is
 * not drawn.
 */
export class FieldMediumStage {
  private readonly pipelines = new RenderPipelineCache(() => this.device);
  private readonly data = new ArrayBuffer(UNIFORM_BYTES);
  private readonly floats = new Float32Array(this.data);
  private readonly words = new Uint32Array(this.data);
  private readonly draws = new Map<string, MediumDraw>();
  private readonly drawn: MediumDraw[] = [];
  private volumePipeline?: GPUComputePipeline;
  private lightPipeline?: GPUComputePipeline;
  private marchLayout?: GPUBindGroupLayout;
  private compositeLayout?: GPUBindGroupLayout;
  private emptyLayout?: GPUBindGroupLayout;
  private emptyGroup?: GPUBindGroup;
  private volumeSampler?: GPUSampler;
  private marchSampler?: GPUSampler;
  private marchSize: [number, number] = [1, 1];
  private frame = 0;

  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.WEBGPU_CONTEXT) private accessor context!: WebGPUContext;
  @Inject(ServiceTokens.SHADER_MANAGER) private accessor shaderManager!: ShaderManager;
  @Inject(ServiceTokens.BIND_GROUP_MANAGER) private accessor bindGroupManager!: BindGroupManager;
  @Inject(ServiceTokens.GPU_PASS_TIMER) private accessor gpuPassTimer!: GPUPassTimer;

  constructor(
    private readonly fields: FieldStage,
    private readonly noise: CloudNoise,
  ) {}

  /** Whether the frame draws any medium (after `prepare`). */
  active(): boolean {
    return this.drawn.length > 0;
  }

  /**
   * The frame's media for its camera, at `time` s of their simulations, over a scene of
   * `width`·`height`: their volumes filled, after the frame's compute.
   */
  prepare(
    commandEncoder: GPUCommandEncoder,
    media: readonly FieldMedium[],
    camera: CameraData,
    time: number,
    width: number,
    height: number,
  ): void {
    this.drawn.length = 0;
    this.frame++;
    this.marchSize = [
      Math.max(1, Math.ceil(width * MARCH_SCALE)),
      Math.max(1, Math.ceil(height * MARCH_SCALE)),
    ];
    const seen = new Set<string>();
    for (const medium of media) {
      const state = this.fields.state(medium);
      if (!state) continue;
      const id = `${medium.entityId}/${medium.key}`;
      seen.add(id);
      const draw = this.ensureDraw(id, medium, state, this.noise.get(commandEncoder));
      this.pack(medium, camera, time);
      this.device.queue.writeBuffer(draw.uniforms, 0, this.data);
      this.drawn.push(draw);
    }
    for (const [id, draw] of this.draws) {
      if (seen.has(id)) continue;
      draw.uniforms.destroy();
      draw.volume?.destroy();
      draw.light?.destroy();
      draw.march?.destroy();
      this.draws.delete(id);
    }
    if (this.drawn.length === 0) return;
    const pass = commandEncoder.beginComputePass({
      label: 'field_medium_volume',
      timestampWrites: this.gpuPassTimer.timestampWrites(commandEncoder, 'fieldMediumVolume'),
    });
    const dispatch = ({ size }: MediumDraw) =>
      pass.dispatchWorkgroups(
        Math.ceil(size[0] / 4),
        Math.ceil(size[1] / 4),
        Math.ceil(size[2] / 4),
      );
    for (const draw of this.drawn) {
      pass.setPipeline(this.ensureVolumePipeline());
      pass.setBindGroup(0, draw.volumeGroup!);
      dispatch(draw);
      pass.setPipeline(this.ensureLightPipeline());
      pass.setBindGroup(0, draw.lightGroup!);
      dispatch(draw);
    }
    pass.end();
  }

  /**
   * March the media into their targets. The shading frame group's scene depth must hold the
   * whole opaque depth (SceneDepthResolvePass).
   */
  march(commandEncoder: GPUCommandEncoder, shadingFrameBindGroup: GPUBindGroup): void {
    for (const draw of this.drawn) {
      const pass = commandEncoder.beginRenderPass({
        label: 'field_medium_march',
        colorAttachments: [
          {
            view: draw.march!.createView(),
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
          },
        ],
        timestampWrites: this.gpuPassTimer.timestampWrites(commandEncoder, 'fieldMedium'),
      });
      pass.setPipeline(this.pipelines.get(this.marchRequest()));
      this.emptyGroup ??= this.device.createBindGroup({
        label: 'field_medium_empty',
        layout: this.emptyBindGroupLayout(),
        entries: [],
      });
      pass.setBindGroup(0, draw.marchGroup!);
      pass.setBindGroup(1, this.emptyGroup);
      pass.setBindGroup(2, this.emptyGroup);
      pass.setBindGroup(3, shadingFrameBindGroup);
      pass.draw(3);
      pass.end();
    }
  }

  /** Lay the marched media over the scene; the caller's encode-state cache is invalid after. */
  encode(renderPass: GPURenderPassEncoder): void {
    if (this.drawn.length === 0) return;
    renderPass.setPipeline(this.pipelines.get(this.compositeRequest()));
    for (const draw of this.drawn) {
      renderPass.setBindGroup(0, draw.compositeGroup!);
      renderPass.draw(3);
    }
  }

  private pack(medium: FieldMedium, camera: CameraData, time: number): void {
    const { floats, words } = this;
    const cells = medium.size[0] * medium.size[1] * medium.size[2];
    const offset = (name: string | undefined): number => {
      if (name === undefined) return NO_FIELD;
      const at = medium.program.fields.indexOf(name);
      if (at < 0) throw new Error(`field program ${medium.program.id} has no field ${name}`);
      return at * cells;
    };
    mat4.invert(floats.subarray(0, 16), camera.viewProjectionMatrix);
    floats.set([camera.position[0], camera.position[1], camera.position[2], this.frame % 1024], 16);
    floats.set([...medium.origin, medium.cellSize * medium.unit], 20);
    words.set([...medium.size, cells], 24);
    words.set(
      [
        offset(medium.field),
        offset(medium.flow?.[0]),
        offset(medium.flow?.[1]),
        offset(medium.flow?.[2]),
      ],
      28,
    );
    floats.set([medium.massExtinction, medium.albedo, medium.unit, time], 32);
    floats.set(
      [
        medium.massExtinction * medium.around,
        medium.cellSize ** 3,
        this.marchSize[0],
        this.marchSize[1],
      ],
      36,
    );
    const [x, y, z] = sceneSettings.lightDirection;
    const length = Math.hypot(x, y, z) || 1;
    floats.set([x / length, y / length, z / length, 0], 40);
  }

  // Each resource is rebuilt with what it was built on: the simulation's state (replaced when it
  // grows), the grid's size and the scene's
  private ensureDraw(
    id: string,
    medium: FieldMedium,
    state: GPUBuffer,
    noise: CloudNoiseTextures,
  ): MediumDraw {
    let draw = this.draws.get(id);
    if (!draw) {
      draw = {
        uniforms: this.device.createBuffer({
          label: `field_medium_uniforms/${id}`,
          size: UNIFORM_BYTES,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        }),
        size: [0, 0, 0],
      };
      this.draws.set(id, draw);
    }
    const [nx, ny, nz] = medium.size;
    const resized = draw.size[0] !== nx || draw.size[1] !== ny || draw.size[2] !== nz;
    if (resized || !draw.volume) {
      draw.volume?.destroy();
      draw.light?.destroy();
      const cells = (label: string) =>
        this.device.createTexture({
          label: `${label}/${id}`,
          size: [nx, ny, nz],
          dimension: '3d',
          format: 'rgba16float',
          usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
        });
      draw.volume = cells('field_medium_volume');
      draw.light = cells('field_medium_light');
      draw.lightGroup = undefined;
      draw.size = [nx, ny, nz];
      draw.volumeGroup = undefined;
      draw.marchGroup = undefined;
    }
    if (draw.state !== state) {
      draw.state = state;
      draw.volumeGroup = undefined;
    }
    draw.volumeGroup ??= this.device.createBindGroup({
      label: `field_medium_volume/${id}`,
      layout: this.ensureVolumePipeline().getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: draw.uniforms } },
        { binding: 1, resource: { buffer: state } },
        { binding: 2, resource: draw.volume.createView() },
      ],
    });
    const [width, height] = this.marchSize;
    if (!draw.march || draw.march.width !== width || draw.march.height !== height) {
      draw.march?.destroy();
      draw.march = this.device.createTexture({
        label: `field_medium_march/${id}`,
        size: [width, height],
        format: MARCH_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      draw.compositeGroup = undefined;
    }
    this.volumeSampler ??= this.device.createSampler({
      label: 'field_medium_volume_sampler',
      magFilter: 'linear',
      minFilter: 'linear',
    });
    draw.lightGroup ??= this.device.createBindGroup({
      label: `field_medium_light/${id}`,
      layout: this.ensureLightPipeline().getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: draw.uniforms } },
        { binding: 1, resource: draw.volume.createView() },
        { binding: 2, resource: this.volumeSampler },
        { binding: 3, resource: draw.light!.createView() },
      ],
    });
    this.marchSampler ??= this.device.createSampler({
      label: 'field_medium_march_sampler',
      magFilter: 'linear',
      minFilter: 'linear',
    });
    draw.marchGroup ??= this.device.createBindGroup({
      label: `field_medium_march/${id}`,
      layout: this.marchBindGroupLayout(),
      entries: [
        { binding: 0, resource: { buffer: draw.uniforms } },
        { binding: 1, resource: draw.volume.createView() },
        { binding: 2, resource: this.volumeSampler },
        { binding: 3, resource: noise.detail.createView() },
        { binding: 4, resource: noise.sampler },
        { binding: 5, resource: draw.light!.createView() },
      ],
    });
    draw.compositeGroup ??= this.device.createBindGroup({
      label: `field_medium_composite/${id}`,
      layout: this.compositeBindGroupLayout(),
      entries: [
        { binding: 0, resource: draw.march.createView() },
        { binding: 1, resource: this.marchSampler },
      ],
    });
    return draw;
  }

  private ensureVolumePipeline(): GPUComputePipeline {
    this.volumePipeline ??= this.device.createComputePipeline({
      label: 'field_medium_volume',
      layout: 'auto',
      compute: {
        module: this.shaderManager.getShaderModule(FIELD_MEDIUM_VOLUME_SHADER),
        entryPoint: 'cs_field_medium_volume',
      },
    });
    return this.volumePipeline;
  }

  private ensureLightPipeline(): GPUComputePipeline {
    this.lightPipeline ??= this.device.createComputePipeline({
      label: 'field_medium_light',
      layout: 'auto',
      compute: {
        module: this.shaderManager.getShaderModule(FIELD_MEDIUM_LIGHT_SHADER),
        entryPoint: 'cs_field_medium_light',
      },
    });
    return this.lightPipeline;
  }

  private marchBindGroupLayout(): GPUBindGroupLayout {
    const fragment = GPUShaderStage.FRAGMENT;
    const volume = { sampleType: 'float', viewDimension: '3d' } as const;
    this.marchLayout ??= this.device.createBindGroupLayout({
      label: 'field_medium_march_bind_group_layout',
      entries: [
        { binding: 0, visibility: fragment, buffer: { type: 'uniform' } },
        { binding: 1, visibility: fragment, texture: volume },
        { binding: 2, visibility: fragment, sampler: { type: 'filtering' } },
        { binding: 3, visibility: fragment, texture: volume },
        { binding: 4, visibility: fragment, sampler: { type: 'filtering' } },
        { binding: 5, visibility: fragment, texture: volume },
      ],
    });
    return this.marchLayout;
  }

  private compositeBindGroupLayout(): GPUBindGroupLayout {
    this.compositeLayout ??= this.device.createBindGroupLayout({
      label: 'field_medium_composite_bind_group_layout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    return this.compositeLayout;
  }

  private emptyBindGroupLayout(): GPUBindGroupLayout {
    this.emptyLayout ??= this.device.createBindGroupLayout({
      label: 'field_medium_empty',
      entries: [],
    });
    return this.emptyLayout;
  }

  private marchRequest(): RenderPipelineRequest {
    return {
      key: 'field_medium_march',
      describe: () => {
        const module = this.shaderManager.getShaderModule(FIELD_MEDIUM_SHADER);
        const empty = this.emptyBindGroupLayout();
        return {
          label: 'field_medium_march_pipeline',
          layout: this.device.createPipelineLayout({
            label: 'field_medium_march_pipeline_layout',
            bindGroupLayouts: [
              this.marchBindGroupLayout(),
              empty,
              empty,
              getOrCreateShadingFrameBindGroupLayout(this.bindGroupManager),
            ],
          }),
          vertex: { module, entryPoint: 'vs_main' },
          fragment: { module, entryPoint: 'fs_main', targets: [{ format: MARCH_FORMAT }] },
          primitive: { topology: 'triangle-list' },
        };
      },
    };
  }

  private compositeRequest(): RenderPipelineRequest {
    return {
      key: 'field_medium_composite',
      describe: () => {
        const module = this.shaderManager.getShaderModule(FIELD_MEDIUM_COMPOSITE_SHADER);
        return {
          label: 'field_medium_composite_pipeline',
          layout: this.device.createPipelineLayout({
            label: 'field_medium_composite_pipeline_layout',
            bindGroupLayouts: [this.compositeBindGroupLayout()],
          }),
          vertex: { module, entryPoint: 'vs_main' },
          fragment: {
            module,
            entryPoint: 'fs_main',
            targets: [
              {
                format: this.context.getSceneColorFormat(),
                // L = L_behind · T + S, T as one minus the source alpha; the target's alpha kept
                blend: {
                  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                  alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
                },
              },
            ],
          },
          primitive: { topology: 'triangle-list' },
          // Over the sky too: the march ends at the surface the scene depth holds
          depthStencil: {
            format: this.context.getDepthStencilFormat(),
            depthWriteEnabled: false,
            depthCompare: 'always',
            stencilWriteMask: 0,
          },
        };
      },
    };
  }
}
