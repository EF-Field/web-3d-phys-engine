import { Inject, ServiceTokens } from '../../core/decorators';
import { GPUPassTimer } from '../../core/GPUPassTimer';
import dofShader from '../../core/shaders/passes/dof.wgsl';
import type { CameraData, SceneDofSettings } from '../../../frame/types';
import { sceneSettings } from '../sceneSettings';

const DOF_HALF_FORMAT: GPUTextureFormat = 'rgba16float';
// 35mm full-frame vertical sensor height (24mm) matching URP DepthOfField
const SENSOR_HEIGHT_METRES = 0.024;

export interface DofTargets {
  getSceneColorTexture(): GPUTexture;
  getSceneColorCopyTexture(): GPUTexture;
  getSceneDepthTexture(): GPUTexture;
}

/**
 * Packs DofParams (8 floats) for dof.wgsl:
 *   [0..3] lens: (focusDistance, cocScalePx, maxRadiusPx, worldUnitsPerMetre)
 *   [4..7] proj: (proj[10], proj[14], proj[15], 0)
 */
export function packDofParams(
  out: Float32Array,
  dof: SceneDofSettings,
  camera: CameraData | undefined,
  height: number,
  worldUnitsPerMetre = sceneSettings.worldUnitsPerMetre,
): void {
  const focalM = Math.max(dof.focalLength, 1) * 0.001;
  const focus = Math.max(dof.focusDistance, focalM + 0.01);
  const aperture = Math.max(dof.aperture, 0.1);
  const maxCocNorm = (focalM * focalM) / (aperture * (focus - focalM) * SENSOR_HEIGHT_METRES);
  const cocScalePx = maxCocNorm * Math.max(height, 1);
  const maxRadiusPx = Math.max(dof.maxBlurRadius * (Math.max(height, 1) / 1080), 1);

  out[0] = focus;
  out[1] = cocScalePx;
  out[2] = maxRadiusPx;
  out[3] = worldUnitsPerMetre;
  out[4] = camera ? camera.projectionMatrix[10] : 0;
  out[5] = camera ? camera.projectionMatrix[14] : 0;
  out[6] = camera ? camera.projectionMatrix[15] : 0;
  out[7] = 0;
}

/**
 * Optional Camera Bokeh Depth-of-Field Pass.
 * Runs ahead of BloomPass when `screenEffects.dof?.active` is true so out-of-focus foreground
 * discs blur into soft bokeh orbs and then bloom. Zero GPU work and zero texture allocation when
 * inactive.
 */
export class DofPass {
  private pipelines?: {
    prefilter: GPURenderPipeline;
    bokeh: GPURenderPipeline;
    composite: GPURenderPipeline;
  };
  private layouts?: {
    prefilter: GPUBindGroupLayout;
    bokeh: GPUBindGroupLayout;
    composite: GPUBindGroupLayout;
  };
  private sampler?: GPUSampler;
  private paramsBuffer?: GPUBuffer;
  private readonly paramsData = new Float32Array(8);

  private halfA?: GPUTexture;
  private halfB?: GPUTexture;
  private halfWidth = 0;
  private halfHeight = 0;
  private boundColorCopy?: GPUTexture;
  private boundDepth?: GPUTexture;
  private prefilterBindGroup?: GPUBindGroup;
  private bokehBindGroup?: GPUBindGroup;
  private compositeBindGroup?: GPUBindGroup;

  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.GPU_PASS_TIMER) private accessor gpuPassTimer!: GPUPassTimer;

  constructor(
    private readonly colorFormat: GPUTextureFormat,
    private readonly targets: DofTargets,
  ) {}

  execute(
    commandEncoder: GPUCommandEncoder,
    dof: SceneDofSettings | undefined,
    camera: CameraData | undefined,
  ): void {
    if (!dof?.active || dof.maxBlurRadius <= 0) return;

    const sceneColor = this.targets.getSceneColorTexture();
    const sceneColorCopy = this.targets.getSceneColorCopyTexture();
    this.ensureResources(sceneColor, sceneColorCopy, this.targets.getSceneDepthTexture());

    packDofParams(this.paramsData, dof, camera, sceneColor.height);
    this.device.queue.writeBuffer(this.paramsBuffer!, 0, this.paramsData);

    // Snapshot HDR sceneColor before reading it in prefilter and full-res composite
    commandEncoder.copyTextureToTexture(
      { texture: sceneColor },
      { texture: sceneColorCopy },
      [sceneColor.width, sceneColor.height],
    );

    const runFullscreen = (
      label: string,
      pipeline: GPURenderPipeline,
      bindGroup: GPUBindGroup,
      target: GPUTextureView,
    ) => {
      const pass = commandEncoder.beginRenderPass({
        label,
        timestampWrites: this.gpuPassTimer.timestampWrites(commandEncoder, 'dof'),
        colorAttachments: [
          { view: target, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] },
        ],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.draw(3);
      pass.end();
    };

    const { prefilter, bokeh, composite } = this.pipelines!;
    runFullscreen('dof_prefilter', prefilter, this.prefilterBindGroup!, this.halfA!.createView());
    runFullscreen('dof_bokeh', bokeh, this.bokehBindGroup!, this.halfB!.createView());
    runFullscreen('dof_composite', composite, this.compositeBindGroup!, sceneColor.createView());
  }

  private ensureResources(
    sceneColor: GPUTexture,
    sceneColorCopy: GPUTexture,
    sceneDepth: GPUTexture,
  ): void {
    const hw = Math.max(1, sceneColor.width >> 1);
    const hh = Math.max(1, sceneColor.height >> 1);
    if (
      this.halfA &&
      this.halfB &&
      this.halfWidth === hw &&
      this.halfHeight === hh &&
      this.boundColorCopy === sceneColorCopy &&
      this.boundDepth === sceneDepth
    ) {
      return;
    }
    this.ensurePipelines();

    if (this.halfWidth !== hw || this.halfHeight !== hh || !this.halfA || !this.halfB) {
      this.halfA?.destroy();
      this.halfB?.destroy();
      const createHalf = (label: string) =>
        this.device.createTexture({
          label,
          size: { width: hw, height: hh },
          format: DOF_HALF_FORMAT,
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
        });
      this.halfA = createHalf('dof_half_a');
      this.halfB = createHalf('dof_half_b');
      this.halfWidth = hw;
      this.halfHeight = hh;
    }

    this.boundColorCopy = sceneColorCopy;
    this.boundDepth = sceneDepth;

    const copyView = sceneColorCopy.createView();
    const depthView = sceneDepth.createView();
    const halfAView = this.halfA.createView();
    const halfBView = this.halfB.createView();

    this.prefilterBindGroup = this.device.createBindGroup({
      label: 'dof_prefilter_bg',
      layout: this.layouts!.prefilter,
      entries: [
        { binding: 0, resource: copyView },
        { binding: 1, resource: this.sampler! },
        { binding: 2, resource: depthView },
        { binding: 3, resource: { buffer: this.paramsBuffer! } },
      ],
    });
    this.bokehBindGroup = this.device.createBindGroup({
      label: 'dof_bokeh_bg',
      layout: this.layouts!.bokeh,
      entries: [
        { binding: 0, resource: halfAView },
        { binding: 1, resource: this.sampler! },
        { binding: 2, resource: { buffer: this.paramsBuffer! } },
      ],
    });
    this.compositeBindGroup = this.device.createBindGroup({
      label: 'dof_composite_bg',
      layout: this.layouts!.composite,
      entries: [
        { binding: 0, resource: copyView },
        { binding: 1, resource: this.sampler! },
        { binding: 2, resource: depthView },
        { binding: 3, resource: { buffer: this.paramsBuffer! } },
        { binding: 4, resource: halfBView },
      ],
    });
  }

  private ensurePipelines(): void {
    if (this.pipelines) return;
    const device = this.device;
    const module = device.createShaderModule({ label: 'dof_shader', code: dofShader });
    this.sampler = device.createSampler({
      label: 'dof_sampler',
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
    this.paramsBuffer = device.createBuffer({
      label: 'dof_params',
      size: this.paramsData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const prefilterLayout = device.createBindGroupLayout({
      label: 'dof_prefilter_layout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    const bokehLayout = device.createBindGroupLayout({
      label: 'dof_bokeh_layout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    const compositeLayout = device.createBindGroupLayout({
      label: 'dof_composite_layout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      ],
    });
    this.layouts = { prefilter: prefilterLayout, bokeh: bokehLayout, composite: compositeLayout };

    const makePipeline = (
      entryPoint: string,
      layout: GPUBindGroupLayout,
      format: GPUTextureFormat,
    ) =>
      device.createRenderPipeline({
        label: `dof_${entryPoint}_pipeline`,
        layout: device.createPipelineLayout({
          label: `dof_${entryPoint}_layout`,
          bindGroupLayouts: [layout],
        }),
        vertex: { module, entryPoint: 'vs_main' },
        fragment: { module, entryPoint, targets: [{ format }] },
        primitive: { topology: 'triangle-list' },
      });

    this.pipelines = {
      prefilter: makePipeline('fs_prefilter', prefilterLayout, DOF_HALF_FORMAT),
      bokeh: makePipeline('fs_bokeh', bokehLayout, DOF_HALF_FORMAT),
      composite: makePipeline('fs_composite', compositeLayout, this.colorFormat),
    };
  }
}
