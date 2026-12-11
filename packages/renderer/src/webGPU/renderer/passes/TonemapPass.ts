import bloomThresholdShader from '../../core/shaders/passes/bloom_threshold.wgsl';
import tonemapShader from '../../core/shaders/passes/tonemap.wgsl';
import { Inject, ServiceTokens } from '../../core/decorators';
import { MaterialBinder } from '../../core/MaterialBinder';
import { sceneSettings } from '../sceneSettings';
import { bloomSettings, packBloomThreshold, resolveBloomChainParams } from './BloomPass';
import { TextureManager } from '../../core/TextureManager';
import { GPUPassTimer } from '../../core/GPUPassTimer';
import type { CameraData, SceneScreenEffects } from '../../../frame/types';
import type { Vec3 } from '../../../types/base';
import { unityGammaToLinear } from '../../../math/color';

export interface TonemapTargets {
  getInputTexture(): GPUTexture;
  getBloomView(): GPUTextureView;
  getOutputView(): GPUTextureView;
}

// Global tonemap controls, mutated by the calibration GUI (module-scoped like the pass
// itself — TonemapPass is renderer-private and constructor-wired, not a DI service).
export const tonemapSettings = {
  // The exposure is sceneSettings.exposure: the pre-exposure of the stored scene color,
  // applied ahead of the bloom, so it is scene state the bloom pass reads too.
  // Grading after the curve, in the encoded (perceptual) domain: contrast about mid grey,
  // saturation about luma. Identity by default.
  contrast: 1.0,
  saturation: 1.0,
  // The color filter, a linear multiplier in AP1 ahead of the curve — the
  // `_ColorGradingCB_ColorFilter` of the reference grading, which applies it in that position.
  // Ahead of the curve a tint moves the mid-tones while a bright pixel still bleaches toward white;
  // a gain after the curve would tint the blacks instead. It stays identity: a global tint is the
  // wrong shape for a per-garment difference, and the grading stages that can lift one material
  // without the others (split toning, lift-gamma-gain) are not reproduced.
  colorFilter: [1.0, 1.0, 1.0] as [number, number, number],
};

/**
 * Tonemap Pass
 *
 * Exposes the HDR scene color (sceneSettings.exposure, a pre-exposure), composites
 * the bloom chain onto it in URP's uber-post form (bloomSettings intensity /
 * subtract / tint), applies the ACES curve and the manual sRGB encode, writing an ENCODED LDR
 * texture that the FXAA pass consumes (FXAA
 * expects perceptual-domain input, so the encode cannot be left to an sRGB view here).
 * Carries no debug code: the debug views are DebugViewPass, which reads this pass's output.
 * A fixed post-process pass with exactly one pipeline and no material variance, so it
 * builds its own shader module and pipeline directly instead of going through the
 * material-pipeline machinery (ShaderManager registration and semantic pipeline keys exist
 * for material shaders). Renderer-private, constructor-wired — same rules as ForwardPass.
 */
// Threshold beyond which an off-screen radial center is pulled back onto the unit circle
const CENTER_CLAMP_TRIGGER = 1.414;

export class TonemapPass {
  private pipeline?: GPURenderPipeline;
  private bindGroupLayout?: GPUBindGroupLayout;
  private bindGroup?: GPUBindGroup;
  private bindGroupInput?: GPUTexture;
  private bindGroupBloomView?: GPUTextureView;
  private bindGroupFlashTex?: GPUTexture;
  private bindGroupMaskTex?: GPUTexture;
  private bindGroupFlashSampler?: GPUSampler;
  private bindGroupMaskSampler?: GPUSampler;
  private linearClamp?: GPUSampler;
  private settingsBuffer?: GPUBuffer;
  // TonemapSettings in tonemap.wgsl: 21 vec4s in struct order (84 floats)
  private readonly settingsData = new Float32Array(84);
  private readonly center = new Float32Array(4);

  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.TEXTURE_MANAGER) private accessor textureManager!: TextureManager;
  @Inject(ServiceTokens.MATERIAL_BINDER) private accessor materialBinder!: MaterialBinder;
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
    elapsedTime = 0,
  ): void {
    const pipeline = this.ensurePipeline();
    const bw = screenEffects.bwFlash;
    const bwActive = Boolean(bw?.active && bw.bwSceneLerp > 0);
    const flashTex = this.materialBinder.resolveTexture(
      bwActive && bw!.useFlashTex ? (bw!.flashTexture ?? undefined) : undefined,
      'gltf_default_white',
      false,
    );
    const maskTex = this.materialBinder.resolveTexture(
      bwActive && bw!.useMaskTex ? (bw!.maskTexture ?? undefined) : undefined,
      'gltf_default_white',
      false,
    );
    const flashSampler = this.getBWSampler(bwActive ? bw!.flashTextureWrap : undefined);
    const maskSampler = this.getBWSampler(bwActive ? bw!.maskTextureWrap : undefined);
    const bindGroup = this.ensureBindGroup(flashTex, maskTex, flashSampler, maskSampler);

    this.settingsData[0] = sceneSettings.exposure;
    this.settingsData[1] = tonemapSettings.contrast;
    // Post-tonemap studio grading saturation stays in params.z; pre-tonemap linear saturation
    // is applied in ACEScg space via params.w.
    this.settingsData[2] = tonemapSettings.saturation;
    const adj = screenEffects.colorAdjustments;
    this.settingsData[3] = adj?.active ? Math.max(0, 1 + adj.saturation / 100) : 1;
    const cf = tonemapSettings.colorFilter;
    this.settingsData[4] = adj?.active ? cf[0] * unityGammaToLinear(adj.color[0]) : cf[0];
    this.settingsData[5] = adj?.active ? cf[1] * unityGammaToLinear(adj.color[1]) : cf[1];
    this.settingsData[6] = adj?.active ? cf[2] * unityGammaToLinear(adj.color[2]) : cf[2];

    const bloomOv = screenEffects.bloom?.active ? screenEffects.bloom : undefined;
    const { threshold: bloomThresh } = resolveBloomChainParams(bloomOv);
    packBloomThreshold(bloomThresh, this.settingsData, 8);
    const useAdditive = Boolean(bloomOv?.useAdditiveMode);
    this.settingsData[12] = bloomOv
      ? (bloomOv.intensity ?? (useAdditive ? 0 : bloomSettings.intensity))
      : bloomSettings.intensity;
    this.settingsData[13] = bloomOv?.subtract ?? bloomSettings.subtract;
    this.settingsData[14] = useAdditive ? (bloomOv?.additiveIntensity ?? 0) : 0;
    this.settingsData[15] = useAdditive ? 1 : 0;
    // Luminance-normalized bloom tint
    const rawTint = bloomOv?.tint;
    const [tr, tg, tb] = rawTint
      ? [unityGammaToLinear(rawTint[0]), unityGammaToLinear(rawTint[1]), unityGammaToLinear(rawTint[2])]
      : bloomSettings.tint;
    const tintLuma = tr * 0.2126729 + tg * 0.7151522 + tb * 0.072175004;
    if (tintLuma > 0) {
      this.settingsData[16] = tr / tintLuma;
      this.settingsData[17] = tg / tintLuma;
      this.settingsData[18] = tb / tintLuma;
    } else {
      this.settingsData[16] = 1;
      this.settingsData[17] = 1;
      this.settingsData[18] = 1;
    }
    this.packScreenEffects(screenEffects, camera, elapsedTime);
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
  private packScreenEffects(
    effects: SceneScreenEffects,
    camera: CameraData | undefined,
    elapsedTime: number,
  ): void {
    const { radialBlur, chromaticAberration, vignette } = effects;
    const data = this.settingsData;
    const blur = Math.max(radialBlur.intensity, 0);
    const split = Math.max(chromaticAberration.intensity, 0);
    const splitOn = split > 0;
    const blurOn = blur > 0;
    this.screenPoint(splitOn ? chromaticAberration.center : radialBlur.center, camera);
    data[20] = this.center[0];
    data[21] = this.center[1];
    data[22] = blur;
    // Force power = 1.0 whenever chromatic aberration is active (default 1.2)
    data[23] = splitOn ? 1.0 : blurOn ? radialBlur.power : 1.2;
    data[24] = split;
    // Separate averageSteps flags for radial blur (.y) and chromatic aberration (.z), plus
    // combined sample count (.w: 6 when both active and blur > 0.01, else 3)
    data[25] = blurOn && radialBlur.averageSteps ? 1 : 0;
    data[26] = splitOn && chromaticAberration.averageSteps ? 1 : 0;
    data[27] = blur > 0.01 && splitOn ? 6 : 3;
    // Post-process Vignette + Volume Vignette blending
    const iFx = Math.max(vignette.intensity, 0);
    const iVol = Math.max(vignette.volumeIntensity ?? 0, 0);
    const fxColor: [number, number, number] = [
      unityGammaToLinear(vignette.color[0]),
      unityGammaToLinear(vignette.color[1]),
      unityGammaToLinear(vignette.color[2]),
    ];
    const volColor: [number, number, number] = vignette.volumeColor
      ? [
          unityGammaToLinear(vignette.volumeColor[0]),
          unityGammaToLinear(vignette.volumeColor[1]),
          unityGammaToLinear(vignette.volumeColor[2]),
        ]
      : [0, 0, 0];
    let vigIntensity = 0;
    let vigColor: [number, number, number] = fxColor;
    let vigSmoothness = vignette.smoothness;
    let vigRounded = vignette.rounded;
    let vigBlink = Boolean(vignette.blink);
    if (iFx > 0 && iVol > 0 && vignette.useIntensityWeightedBlend) {
      const sum = iFx + iVol;
      const wFx = iFx / sum;
      const wVol = iVol / sum;
      const vs = vignette.volumeSmoothness ?? 0.2;
      vigIntensity = Math.min(1, sum);
      vigColor = [
        fxColor[0] * wFx + volColor[0] * wVol,
        fxColor[1] * wFx + volColor[1] * wVol,
        fxColor[2] * wFx + volColor[2] * wVol,
      ];
      vigSmoothness = vignette.smoothness * wFx + vs * wVol;
      vigRounded = iFx >= iVol ? vignette.rounded : Boolean(vignette.volumeRounded);
    } else if (iFx > 0) {
      vigIntensity = iFx;
    } else if (iVol > 0) {
      vigIntensity = iVol;
      vigColor = volColor;
      vigSmoothness = vignette.volumeSmoothness ?? 0.2;
      vigRounded = Boolean(vignette.volumeRounded);
      vigBlink = false;
    }

    data.set(vigColor, 28);
    // URP's vignette scales: three screen halves at full intensity, an exponent up to 5
    data[31] = vigIntensity * 3;
    data[32] = Math.max(vigSmoothness * 5, 0.01);
    const input = this.targets.getInputTexture();
    data[33] = vigRounded ? input.width / input.height : 1;
    data[34] = vigBlink ? 1 : 0;
    data[35] = 0;

    // BWFlash impact post-effect parameters
    const bw = effects.bwFlash;
    if (bw?.active && bw.bwSceneLerp > 0) {
      const hasFlashTex = bw.useFlashTex && Boolean(bw.flashTexture);
      const hasMaskTex = bw.useMaskTex && Boolean(bw.maskTexture);
      // bw_threshold: bwThreshold, colorBias, colorInverse, maskUsePolarUV
      data[36] = bw.bwThreshold;
      data[37] = bw.colorBias;
      data[38] = bw.colorInverse ? 1 : 0;
      data[39] = bw.maskUsePolarUV ? 1 : 0;
      // bw_params: centerPosition.xy, flashTexSpeed.xy
      data[40] = bw.centerPosition[0];
      data[41] = bw.centerPosition[1];
      data[42] = bw.flashTexSpeed[0];
      data[43] = bw.flashTexSpeed[1];
      // bw_params2: flashTexTiling.xy, flashTexOffset.xy
      data[44] = bw.flashTexTiling[0];
      data[45] = bw.flashTexTiling[1];
      data[46] = bw.flashTexOffset[0];
      data[47] = bw.flashTexOffset[1];
      // bw_params3: maskTexTiling.xy, maskTexOffset.xy
      data[48] = bw.maskTexTiling[0];
      data[49] = bw.maskTexTiling[1];
      data[50] = bw.maskTexOffset[0];
      data[51] = bw.maskTexOffset[1];
      // bw_params4: flashIntensity.xy, maskIntensity, bwSceneLerp
      data[52] = bw.flashIntensity[0];
      data[53] = bw.flashIntensity[1];
      data[54] = bw.maskIntensity;
      data[55] = bw.bwSceneLerp;
      // bw_flash_color: flashColor.rgb, useFlashTex
      data[56] = bw.flashColor[0];
      data[57] = bw.flashColor[1];
      data[58] = bw.flashColor[2];
      data[59] = hasFlashTex ? 1 : 0;
      // bw_bg_color: backGroundColor.rgb, useMaskTex
      data[60] = bw.backGroundColor[0];
      data[61] = bw.backGroundColor[1];
      data[62] = bw.backGroundColor[2];
      data[63] = hasMaskTex ? 1 : 0;
      // bw_extra: elapsedTime (_Time.y)
      data[64] = elapsedTime;
      data[65] = 0;
      data[66] = 0;
      data[67] = 0;
    } else {
      data.fill(0, 36, 68);
    }

    // ShadowsMidtonesHighlights (URP Volume override; inactive = 0 cost in shader)
    const smh = effects.shadowsMidtonesHighlights;
    if (smh?.active) {
      data.set([smh.shadows[0], smh.shadows[1], smh.shadows[2], 1], 68);
      data.set([smh.midtones[0], smh.midtones[1], smh.midtones[2], 0], 72);
      data.set([smh.highlights[0], smh.highlights[1], smh.highlights[2], 0], 76);
      data.set([smh.shadowsStart, smh.shadowsEnd, smh.highlightsStart, smh.highlightsEnd], 80);
    } else {
      data.fill(0, 68, 84);
    }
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
    // Clamp radial centers past radius 1.414 back onto the unit circle (radius 1.0) and
    // clamps final viewport UV to [0, 1].
    const reach = Math.hypot(nx, ny);
    if (reach > CENTER_CLAMP_TRIGGER) {
      nx /= reach;
      ny /= reach;
    }
    out[0] = Math.min(1, Math.max(0, nx * 0.5 + 0.5));
    out[1] = Math.min(1, Math.max(0, 0.5 - ny * 0.5));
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
          texture: { sampleType: 'float' },
        },
        {
          binding: 5,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float' },
        },
        {
          binding: 6,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: 'filtering' },
        },
        {
          binding: 7,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: 'filtering' },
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

  /** Linear sampler honoring Unity Texture2D WrapU/WrapV (0=repeat, 1=clamp, 2=mirror; 3=mirror-once clamped to 1). */
  private getBWSampler(wrap?: [number, number]): GPUSampler {
    const clampWrap = (w: number | undefined) => (w === 1 || w === 3 ? 1 : w === 2 ? 2 : 0);
    return this.textureManager.getUnitySampler({
      wrapU: clampWrap(wrap?.[0]),
      wrapV: clampWrap(wrap?.[1]),
      filterMode: 1,
      aniso: 1,
    });
  }

  private ensureBindGroup(
    flashTex: GPUTexture,
    maskTex: GPUTexture,
    flashSampler: GPUSampler,
    maskSampler: GPUSampler,
  ): GPUBindGroup {
    const input = this.targets.getInputTexture();
    const bloomView = this.targets.getBloomView();
    if (
      this.bindGroup &&
      this.bindGroupInput === input &&
      this.bindGroupBloomView === bloomView &&
      this.bindGroupFlashTex === flashTex &&
      this.bindGroupMaskTex === maskTex &&
      this.bindGroupFlashSampler === flashSampler &&
      this.bindGroupMaskSampler === maskSampler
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
        { binding: 4, resource: this.textureManager.viewOf(flashTex) },
        { binding: 5, resource: this.textureManager.viewOf(maskTex) },
        { binding: 6, resource: flashSampler },
        { binding: 7, resource: maskSampler },
      ],
    });
    this.bindGroupInput = input;
    this.bindGroupBloomView = bloomView;
    this.bindGroupFlashTex = flashTex;
    this.bindGroupMaskTex = maskTex;
    this.bindGroupFlashSampler = flashSampler;
    this.bindGroupMaskSampler = maskSampler;
    return this.bindGroup;
  }
}
