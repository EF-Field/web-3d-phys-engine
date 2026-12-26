import bloomThresholdShader from '../../core/shaders/passes/bloom_threshold.wgsl';
import colorLutShader from '../../core/shaders/passes/color_lut.wgsl';
import tonemapShader from '../../core/shaders/passes/tonemap.wgsl';
import { packParams, paramLayout, paramStructWGSL } from '../../../params/layout';
import { Inject, ServiceTokens } from '../../core/decorators';
import { bloomSettings, packBloomThreshold } from './BloomPass';
import { GRADING_PARAMS, gradingSettings } from './grading';
import { GPUPassTimer } from '../../core/GPUPassTimer';
import type { CameraData, SceneScreenEffects } from '../../../frame/types';
import type { Vec3 } from '../../../types/base';
import { sceneExposure } from '../autoExposure';
import { sceneSettings, type TonemapMode } from '../sceneSettings';

export interface TonemapTargets {
  getInputTexture(): GPUTexture;
  /** The forward pass's depth: what the geometry covered, the coverage of a matte background */
  getDepthTexture(): GPUTexture;
  getBloomView(): GPUTextureView;
  getOutputView(): GPUTextureView;
}

// The color LUT's edge, in texels: the reference's LogLut size
const LUT_SIZE = 32;
const GRADING_LAYOUT = paramLayout(GRADING_PARAMS);

/**
 * Tonemap Pass
 *
 * Exposes the HDR scene color (sceneSettings.exposure, a pre-exposure), composites
 * the bloom chain onto it in URP's uber-post form (bloomSettings intensity /
 * subtract / tint), looks the result up in the color LUT (gradingSettings and the ACES curve,
 * rebaked by a compute dispatch whenever a grading value changes) and applies the manual sRGB
 * encode (sceneSettings.tonemap 'kuro': the Kuro curve ahead of a curve-less LUT and a 2.2 power
 * encode instead), writing an ENCODED LDR
 * texture that the FXAA pass consumes (FXAA
 * expects perceptual-domain input, so the encode cannot be left to an sRGB view here).
 * Carries no debug code: the debug views are DebugViewPass, which reads this pass's output.
 * A fixed post-process pass with exactly one pipeline and no material variance, so it
 * builds its own shader module and pipeline directly instead of going through the
 * material-pipeline machinery (ShaderManager registration and semantic pipeline keys exist
 * for material shaders). Renderer-private, constructor-wired — same rules as ForwardPass.
 */
// How far from the screen's centre, in NDC, the radial blur and split centre may sit
const CENTER_REACH = 1.414;

export class TonemapPass {
  private pipeline?: GPURenderPipeline;
  private bindGroupLayout?: GPUBindGroupLayout;
  private bindGroup?: GPUBindGroup;
  private bindGroupInput?: GPUTexture;
  private bindGroupBloomView?: GPUTextureView;
  private bindGroupDepth?: GPUTexture;
  private linearClamp?: GPUSampler;
  private settingsBuffer?: GPUBuffer;
  // TonemapSettings in tonemap.wgsl: nine vec4s in struct order
  private readonly settingsData = new Float32Array(36);
  private lutPipeline?: GPUComputePipeline;
  private lutBindGroup?: GPUBindGroup;
  private lut?: GPUTexture;
  private gradingBuffer?: GPUBuffer;
  private readonly gradingData = new ArrayBuffer(GRADING_LAYOUT.byteSize);
  // The grading values the LUT was last baked from
  private readonly bakedGrading = new Uint8Array(GRADING_LAYOUT.byteSize);
  private lutBaked = false;
  private bakedTonemap?: TonemapMode;
  private curveBuffer?: GPUBuffer;
  private readonly center = new Float32Array(4);

  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.GPU_PASS_TIMER) private accessor gpuPassTimer!: GPUPassTimer;

  /**
   * `outputFormat` is the renderer's choice of LDR target format, not something the context
   * dictates, so it stays an argument. The three views are closures: the scene-color texture
   * is recreated on resize, and the bloom and output views can change per frame.
   */
  constructor(
    private readonly outputFormat: GPUTextureFormat,
    private readonly targets: TonemapTargets,
  ) {}

  execute(
    commandEncoder: GPUCommandEncoder,
    screenEffects: SceneScreenEffects,
    camera: CameraData | undefined,
    matte: boolean,
    bloom = true,
  ): void {
    const pipeline = this.ensurePipeline();
    const bindGroup = this.ensureBindGroup();
    this.bakeLut(commandEncoder);

    this.settingsData[0] = sceneExposure();
    this.settingsData[1] = sceneSettings.tonemap === 'kuro' ? 1 : 0;
    packBloomThreshold(bloomSettings.threshold, this.settingsData, 4);
    // Zero intensity makes the composite the scene colour; the sampler still needs a valid
    // input (a low-quality capture binds a transparent texel instead of building the chain).
    this.settingsData[8] = bloom ? bloomSettings.intensity : 0;
    this.settingsData[9] = bloom ? bloomSettings.subtract : 0;
    this.settingsData.set(bloomSettings.tint, 12);
    this.packScreenEffects(screenEffects, camera);
    this.settingsData[32] = matte ? 1 : 0;
    this.device.queue.writeBuffer(this.settingsBuffer!, 0, this.settingsData);

    const renderPass = commandEncoder.beginRenderPass({
      label: 'tonemap_pass',
      timestampWrites: this.gpuPassTimer.timestampWrites(commandEncoder, 'tonemap'),
      colorAttachments: [
        {
          view: this.targets.getOutputView(),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: [0, 0, 0, 1],
        },
      ],
    });

    renderPass.setPipeline(pipeline);
    renderPass.setBindGroup(0, bindGroup);
    renderPass.draw(3);
    renderPass.end();
  }

  // The blur and the split share one centre, the split's while it is on
  private packScreenEffects(effects: SceneScreenEffects, camera: CameraData | undefined): void {
    const { radialBlur, chromaticAberration, vignette } = effects;
    const data = this.settingsData;
    const split = chromaticAberration.intensity > 0;
    this.screenPoint(split ? chromaticAberration.center : radialBlur.center, camera);
    data[16] = this.center[0];
    data[17] = this.center[1];
    data[18] = Math.max(radialBlur.intensity, 0);
    data[19] = radialBlur.intensity > 0 ? radialBlur.power : 1;
    data[20] = Math.max(chromaticAberration.intensity, 0);
    data[21] =
      (radialBlur.intensity > 0 && radialBlur.averageSteps) ||
      (split && chromaticAberration.averageSteps)
        ? 1
        : 0;
    data.set(vignette.color, 24);
    // URP's vignette scales: three screen halves at full intensity, an exponent up to 5
    data[27] = Math.max(vignette.intensity, 0) * 3;
    data[28] = Math.max(vignette.smoothness * 5, 0.01);
    const input = this.targets.getInputTexture();
    data[29] = vignette.rounded ? input.width / input.height : 1;
  }

  // `point`'s viewport uv (y down) through the camera, the screen's middle when there is none or
  // it is behind the camera
  private screenPoint(point: Vec3 | null, camera: CameraData | undefined): void {
    const out = this.center;
    out[0] = 0.5;
    out[1] = 0.5;
    if (!point || !camera) return;
    const m = camera.viewProjectionMatrix;
    const [x, y, z] = point;
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (w <= 1e-5) return;
    let nx = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w;
    let ny = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
    // The centre stays within the circle through the screen's corners: a point far off screen
    // would otherwise stretch every sample line across the frame
    const reach = Math.hypot(nx, ny);
    if (reach > CENTER_REACH) {
      nx *= CENTER_REACH / reach;
      ny *= CENTER_REACH / reach;
    }
    out[0] = nx * 0.5 + 0.5;
    out[1] = 0.5 - ny * 0.5;
  }

  private ensurePipeline(): GPURenderPipeline {
    if (this.pipeline) {
      return this.pipeline;
    }

    const shaderModule = this.device.createShaderModule({
      label: 'tonemap_shader',
      code: bloomThresholdShader + tonemapShader,
    });

    this.linearClamp = this.device.createSampler({
      label: 'tonemap_linear_clamp',
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
      addressModeW: 'clamp-to-edge',
    });

    this.bindGroupLayout = this.device.createBindGroupLayout({
      label: 'tonemap_bind_group_layout',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT,
          // Sampled between texels by the radial blur: the HDR target is rgba16float, filterable
          texture: { sampleType: 'float' },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float' },
        },
        {
          binding: 3,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: 'filtering' },
        },
        {
          binding: 4,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float', viewDimension: '3d' },
        },
        {
          binding: 5,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'depth' },
        },
      ],
    });

    this.pipeline = this.device.createRenderPipeline({
      label: 'tonemap_pipeline',
      layout: this.device.createPipelineLayout({
        label: 'tonemap_pipeline_layout',
        bindGroupLayouts: [this.bindGroupLayout],
      }),
      vertex: { module: shaderModule, entryPoint: 'vs_main' },
      fragment: {
        module: shaderModule,
        entryPoint: 'fs_main',
        targets: [{ format: this.outputFormat }],
      },
      primitive: { topology: 'triangle-list' },
    });

    return this.pipeline;
  }

  private ensureBindGroup(): GPUBindGroup {
    const input = this.targets.getInputTexture();
    const bloomView = this.targets.getBloomView();
    const depth = this.targets.getDepthTexture();
    if (
      this.bindGroup &&
      this.bindGroupInput === input &&
      this.bindGroupBloomView === bloomView &&
      this.bindGroupDepth === depth
    ) {
      return this.bindGroup;
    }

    if (!this.settingsBuffer) {
      this.settingsBuffer = this.device.createBuffer({
        label: 'tonemap_settings',
        size: this.settingsData.byteLength,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
    }

    this.bindGroup = this.device.createBindGroup({
      label: 'tonemap_bind_group',
      layout: this.bindGroupLayout!,
      entries: [
        { binding: 0, resource: input.createView() },
        { binding: 1, resource: { buffer: this.settingsBuffer } },
        { binding: 2, resource: bloomView },
        { binding: 3, resource: this.linearClamp! },
        { binding: 4, resource: this.ensureLut().createView({ dimension: '3d' }) },
        { binding: 5, resource: depth.createView({ aspect: 'depth-only' }) },
      ],
    });
    this.bindGroupInput = input;
    this.bindGroupBloomView = bloomView;
    this.bindGroupDepth = depth;
    return this.bindGroup;
  }

  private ensureLut(): GPUTexture {
    this.lut ??= this.device.createTexture({
      label: 'tonemap_color_lut',
      dimension: '3d',
      size: [LUT_SIZE, LUT_SIZE, LUT_SIZE],
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    return this.lut;
  }

  // Rebakes the LUT when a grading value or the tonemap mode differs from the ones it was baked
  // from
  private bakeLut(commandEncoder: GPUCommandEncoder): void {
    packParams(GRADING_LAYOUT, gradingSettings, this.gradingData);
    const packed = new Uint8Array(this.gradingData);
    const tonemap = sceneSettings.tonemap;
    if (
      this.lutBaked &&
      this.bakedTonemap === tonemap &&
      packed.every((byte, i) => byte === this.bakedGrading[i])
    ) {
      return;
    }
    this.bakedGrading.set(packed);
    this.bakedTonemap = tonemap;
    this.lutBaked = true;

    if (!this.lutPipeline) {
      const module = this.device.createShaderModule({
        label: 'color_lut_shader',
        code: paramStructWGSL('GradingParams', GRADING_LAYOUT) + '\n' + colorLutShader,
      });
      this.lutPipeline = this.device.createComputePipeline({
        label: 'color_lut_pipeline',
        layout: 'auto',
        compute: { module, entryPoint: 'bake' },
      });
      this.gradingBuffer = this.device.createBuffer({
        label: 'color_lut_grading',
        size: GRADING_LAYOUT.byteSize,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.curveBuffer = this.device.createBuffer({
        label: 'color_lut_curve',
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.lutBindGroup = this.device.createBindGroup({
        label: 'color_lut_bind_group',
        layout: this.lutPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.gradingBuffer } },
          { binding: 1, resource: this.ensureLut().createView({ dimension: '3d' }) },
          { binding: 2, resource: { buffer: this.curveBuffer } },
        ],
      });
    }
    this.device.queue.writeBuffer(this.gradingBuffer!, 0, this.gradingData);
    this.device.queue.writeBuffer(
      this.curveBuffer!,
      0,
      new Float32Array([tonemap === 'kuro' ? 1 : 0, 0, 0, 0]),
    );

    const pass = commandEncoder.beginComputePass({ label: 'color_lut_bake' });
    pass.setPipeline(this.lutPipeline);
    pass.setBindGroup(0, this.lutBindGroup!);
    const groups = LUT_SIZE / 4;
    pass.dispatchWorkgroups(groups, groups, groups);
    pass.end();
  }
}
