import { Inject, ServiceTokens } from '../../core/decorators';
import {
  ATMOSPHERE_FLOATS,
  effectiveEnvironmentSource,
  packAtmosphere,
  sceneEnvironment,
} from '../sceneEnvironment';
import { ENVIRONMENT_BAKE_SHADER } from '../../core/shaders/create';
import { ShaderManager } from '../../core/shaders/ShaderManager';
import { sceneSettings } from '../sceneSettings';
import type { EquirectImage } from '../../../assets/hdr';
import { GPUPassTimer } from '../../core/GPUPassTimer';
import { AtmosphereLUTs } from './AtmosphereLUTs';

// The source cubemap the IBL is prefiltered from and the probe projected from
const SOURCE_SIZE = 256;
const SOURCE_MIPS = 9; // 256 .. 1
// The IBL cubemap: mip m holds roughness 2^((m - 5) / 1.2), so r = 1 is mip 5 and the
// shading's mip formula never reads past it (hgrp-shading-model §1.10)
const IBL_SIZE = 128;
const IBL_MIPS = 6;
// The source level the spherical harmonics are projected from (32 x 32 per face)
const SH_LEVEL = 3;
const FORMAT: GPUTextureFormat = 'rgba16float';
const WHITE: readonly [number, number, number] = [1, 1, 1];
// SHAr, SHAg, SHAb and (peak, 0, 0, 0): struct EnvironmentSH in core/uniforms.wgsl
export const ENVIRONMENT_SH_BYTE_SIZE = 64;

/**
 * Bakes the scene environment (renderer/sceneEnvironment.ts) into the IBL cubemap and the
 * probe's L1 spherical harmonics the HGRP frame bind group exposes (group 3 bindings 6-8). The
 * textures and the buffer are allocated once and rewritten in place, so the bind group never
 * goes stale; a bake is encoded only when the effective source changes.
 */
export class EnvironmentBakePass {
  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.GPU_PASS_TIMER) private accessor gpuPassTimer!: GPUPassTimer;
  @Inject(ServiceTokens.SHADER_MANAGER) private accessor shaderManager!: ShaderManager;

  private sourceTexture?: GPUTexture;
  private iblTexture?: GPUTexture;
  private iblCubeView?: GPUTextureView;
  private sourceView?: GPUTextureView;
  private shBuffer?: GPUBuffer;
  private linearSampler?: GPUSampler;
  private readonly atmosphereData = new Float32Array(ATMOSPHERE_FLOATS);
  // The atmosphere's tables, filled with each bake of it; the sky stage reads them too
  readonly atmosphere = new AtmosphereLUTs();
  private equirectTexture?: GPUTexture;
  private equirectImage?: EquirectImage;
  private pipelines?: {
    equirect: GPURenderPipeline;
    procedural: GPURenderPipeline;
    downsample: GPURenderPipeline;
    prefilter: GPURenderPipeline;
    sh: GPUComputePipeline;
  };
  // What the textures hold: the HDRI object, or the atmosphere's packed parameters
  private bakedKey?: EquirectImage | string;

  getIBLView(): GPUTextureView {
    this.ensureResources();
    return this.iblCubeView!;
  }

  /** The source cubemap at full resolution (mip 0), before the IBL's prefiltering. */
  getSourceView(): GPUTextureView {
    this.ensureResources();
    this.sourceView ??= this.sourceTexture!.createView({
      dimension: 'cube',
      baseMipLevel: 0,
      mipLevelCount: 1,
    });
    return this.sourceView;
  }

  getSampler(): GPUSampler {
    this.ensureResources();
    return this.linearSampler!;
  }

  /**
   * What the environment does to the key light, per channel: the atmosphere's sunlight relative
   * to the reference sun's; an HDRI leaves it as set.
   */
  getKeyLight(): readonly [number, number, number] {
    return effectiveEnvironmentSource() === 'procedural' ? this.atmosphere.getKeyLight() : WHITE;
  }

  getSHBuffer(): GPUBuffer {
    this.ensureResources();
    return this.shBuffer!;
  }

  /** Encodes a bake ahead of the frame's draws when the effective source has changed. */
  execute(commandEncoder: GPUCommandEncoder): void {
    this.ensureResources();
    const source = effectiveEnvironmentSource();
    const procedural =
      source === 'procedural'
        ? packAtmosphere(
            sceneEnvironment.atmosphere,
            sceneSettings.lightDirection,
            this.atmosphereData,
          )
        : undefined;
    const key = procedural ? `atmosphere:${procedural.join(',')}` : sceneEnvironment.hdri!;
    if (key === this.bakedKey) {
      return;
    }
    this.bakedKey = key;
    const pipelines = this.ensurePipelines();

    if (!procedural) {
      const bindGroup = this.device.createBindGroup({
        layout: pipelines.equirect.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: this.uploadEquirect(sceneEnvironment.hdri!).createView() },
        ],
      });
      this.renderFaces(commandEncoder, pipelines.equirect, bindGroup, this.sourceTexture!, 0);
    } else {
      this.atmosphere.encode(commandEncoder, procedural);
      const bindGroup = this.device.createBindGroup({
        layout: pipelines.procedural.getBindGroupLayout(0),
        entries: [
          { binding: 1, resource: { buffer: this.atmosphere.getUniformBuffer() } },
          { binding: 2, resource: this.atmosphere.getSkyView() },
          { binding: 3, resource: this.atmosphere.getSampler() },
        ],
      });
      this.renderFaces(commandEncoder, pipelines.procedural, bindGroup, this.sourceTexture!, 0);
    }

    for (let mip = 1; mip < SOURCE_MIPS; mip++) {
      const bindGroup = this.device.createBindGroup({
        layout: pipelines.downsample.getBindGroupLayout(0),
        entries: [
          {
            binding: 0,
            resource: this.sourceTexture!.createView({
              dimension: 'cube',
              baseMipLevel: mip - 1,
              mipLevelCount: 1,
            }),
          },
          { binding: 1, resource: this.linearSampler! },
        ],
      });
      this.renderFaces(commandEncoder, pipelines.downsample, bindGroup, this.sourceTexture!, mip);
    }

    const prefilterGroup = this.device.createBindGroup({
      layout: pipelines.prefilter.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.sourceTexture!.createView({ dimension: 'cube' }) },
        { binding: 1, resource: this.linearSampler! },
      ],
    });
    for (let mip = 0; mip < IBL_MIPS; mip++) {
      this.renderFaces(commandEncoder, pipelines.prefilter, prefilterGroup, this.iblTexture!, mip);
    }

    const pass = commandEncoder.beginComputePass({
      label: 'environment_sh',
      timestampWrites: this.gpuPassTimer.timestampWrites(commandEncoder, 'environmentSH'),
    });
    pass.setPipeline(pipelines.sh);
    pass.setBindGroup(
      0,
      this.device.createBindGroup({
        layout: pipelines.sh.getBindGroupLayout(0),
        entries: [
          {
            binding: 0,
            resource: this.sourceTexture!.createView({
              dimension: '2d-array',
              baseMipLevel: SH_LEVEL,
              mipLevelCount: 1,
            }),
          },
          { binding: 1, resource: { buffer: this.shBuffer! } },
        ],
      }),
    );
    pass.dispatchWorkgroups(1);
    pass.end();
  }

  // One fullscreen triangle per face of `mip`; the instance index carries face + 6 x mip
  private renderFaces(
    commandEncoder: GPUCommandEncoder,
    pipeline: GPURenderPipeline,
    bindGroup: GPUBindGroup,
    target: GPUTexture,
    mip: number,
  ): void {
    for (let face = 0; face < 6; face++) {
      const pass = commandEncoder.beginRenderPass({
        label: `environment_bake_f${face}_m${mip}`,
        timestampWrites: this.gpuPassTimer.timestampWrites(commandEncoder, 'environmentBake'),
        colorAttachments: [
          {
            view: target.createView({
              dimension: '2d',
              baseMipLevel: mip,
              mipLevelCount: 1,
              baseArrayLayer: face,
              arrayLayerCount: 1,
            }),
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
          },
        ],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.draw(3, 1, 0, face + 6 * mip);
      pass.end();
    }
  }

  // The decoded image as an rgba32float texture, kept while it is the source
  private uploadEquirect(image: EquirectImage): GPUTexture {
    if (this.equirectImage !== image) {
      this.equirectTexture?.destroy();
      this.equirectTexture = this.device.createTexture({
        label: 'environmentEquirect',
        size: [image.width, image.height],
        format: 'rgba32float',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      this.device.queue.writeTexture(
        { texture: this.equirectTexture },
        image.data as Float32Array<ArrayBuffer>,
        { bytesPerRow: image.width * 16 },
        [image.width, image.height],
      );
      this.equirectImage = image;
    }
    return this.equirectTexture!;
  }

  private ensureResources(): void {
    if (this.sourceTexture) {
      return;
    }
    const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    this.sourceTexture = this.device.createTexture({
      label: 'environmentSource',
      size: [SOURCE_SIZE, SOURCE_SIZE, 6],
      mipLevelCount: SOURCE_MIPS,
      format: FORMAT,
      usage,
    });
    this.iblTexture = this.device.createTexture({
      label: 'environmentIBL',
      size: [IBL_SIZE, IBL_SIZE, 6],
      mipLevelCount: IBL_MIPS,
      format: FORMAT,
      usage,
    });
    this.iblCubeView = this.iblTexture.createView({ dimension: 'cube' });
    this.shBuffer = this.device.createBuffer({
      label: 'environmentSH',
      size: ENVIRONMENT_SH_BYTE_SIZE,
      usage: GPUBufferUsage.STORAGE,
    });
    this.linearSampler = this.device.createSampler({
      label: 'environmentSampler',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
    });
  }

  private ensurePipelines(): NonNullable<EnvironmentBakePass['pipelines']> {
    if (this.pipelines) {
      return this.pipelines;
    }
    const module = this.shaderManager.getShaderModule(ENVIRONMENT_BAKE_SHADER);
    const render = (entryPoint: string): GPURenderPipeline =>
      this.device.createRenderPipeline({
        label: `environment_${entryPoint}`,
        layout: 'auto',
        vertex: { module, entryPoint: 'vs_face' },
        fragment: { module, entryPoint, targets: [{ format: FORMAT }] },
        primitive: { topology: 'triangle-list' },
      });
    this.pipelines = {
      equirect: render('fs_equirect'),
      procedural: render('fs_procedural'),
      downsample: render('fs_downsample'),
      prefilter: render('fs_prefilter'),
      sh: this.device.createComputePipeline({
        label: 'environment_sh',
        layout: 'auto',
        compute: { module, entryPoint: 'cs_sh' },
      }),
    };
    return this.pipelines;
  }
}
