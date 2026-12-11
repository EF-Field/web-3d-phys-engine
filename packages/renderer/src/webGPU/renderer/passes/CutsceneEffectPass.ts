import cutsceneEffectShader from '../../core/shaders/passes/cutscene_effect.wgsl';
import { Inject, ServiceTokens } from '../../core/decorators';
import { GPUPassTimer } from '../../core/GPUPassTimer';
import { unityGammaToLinear } from '../../../math/color';
import type { CameraData, SceneCutsceneEffect } from '../../../frame/types';
import { sceneSettings } from '../sceneSettings';

const INITIAL_CAPACITY = 32;
// WebGPU minUniformBufferOffsetAlignment = 256 bytes (64 floats)
const ENTRY_STRIDE_BYTES = 256;
const ENTRY_STRIDE_FLOATS = ENTRY_STRIDE_BYTES / 4;
// CutsceneEffectUniforms in cutscene_effect.wgsl: 8 vec4s = 128 bytes
const UNIFORM_BIND_BYTES = 128;

export interface CutsceneEffectTargets {
  getSceneColorTexture(): GPUTexture;
  getSceneDepthTexture(): GPUTexture;
}

/**
 * Cutscene Effect Pass (full-screen parametric cutscene overlay shapes and blending).
 * Draws transformed quads with additive Light (3x) or multiplicative Dark shading
 * directly onto the HDR scene color target ahead of bloom and tonemapping.
 */
export class CutsceneEffectPass {
  private lightPipeline?: GPURenderPipeline;
  private darkPipeline?: GPURenderPipeline;
  private bindGroupLayout?: GPUBindGroupLayout;
  private bindGroup?: GPUBindGroup;
  private boundDepth?: GPUTexture;
  private uniformBuffer?: GPUBuffer;
  private capacity = INITIAL_CAPACITY;
  private data = new Float32Array(INITIAL_CAPACITY * ENTRY_STRIDE_FLOATS);

  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.GPU_PASS_TIMER) private accessor gpuPassTimer!: GPUPassTimer;

  constructor(
    private readonly colorFormat: GPUTextureFormat,
    private readonly targets: CutsceneEffectTargets,
  ) {}

  execute(
    commandEncoder: GPUCommandEncoder,
    cutscene: SceneCutsceneEffect | undefined,
    camera: CameraData | undefined,
  ): void {
    if (!cutscene?.active || cutscene.effectList.length === 0) return;
    const count = cutscene.effectList.length;
    this.ensurePipelines();
    this.ensureCapacity(count);
    const bindGroup = this.ensureBindGroup();

    const colorTex = this.targets.getSceneColorTexture();
    const width = Math.max(colorTex.width, 1);
    const height = Math.max(colorTex.height, 1);
    const projA = camera ? camera.projectionMatrix[10] : 0;
    const projB = camera ? camera.projectionMatrix[14] : 0;
    const projW = camera ? camera.projectionMatrix[15] : 0;
    const units = sceneSettings.worldUnitsPerMetre;

    for (let i = 0; i < count; i++) {
      const e = cutscene.effectList[i];
      const o = i * ENTRY_STRIDE_FLOATS;
      // base_color: Unity Material.SetColor converts sRGB RGB -> linear, alpha unchanged
      this.data[o + 0] = unityGammaToLinear(e.color[0]);
      this.data[o + 1] = unityGammaToLinear(e.color[1]);
      this.data[o + 2] = unityGammaToLinear(e.color[2]);
      this.data[o + 3] = e.color[3];
      // scale_screen
      this.data[o + 4] = e.xScale;
      this.data[o + 5] = e.yScale;
      this.data[o + 6] = width;
      this.data[o + 7] = height;
      // ranges
      this.data[o + 8] = e.para1;
      this.data[o + 9] = e.para2;
      this.data[o + 10] = e.leftFadeRange;
      this.data[o + 11] = e.rightFadeRange;
      // options_depth
      this.data[o + 12] = e.option;
      this.data[o + 13] = e.shapeOption;
      this.data[o + 14] = e.depthFadePosition;
      this.data[o + 15] = e.nearFadeIntensity;
      // offset_rot_depth (rotation in degrees — shader multiplies by DEG_TO_RAD)
      this.data[o + 16] = e.xOffset;
      this.data[o + 17] = e.yOffset;
      this.data[o + 18] = e.rotation;
      this.data[o + 19] = e.depthFadeRange;
      // intensity_total
      this.data[o + 20] = cutscene.lightIntensity;
      this.data[o + 21] = cutscene.darkIntensity;
      this.data[o + 22] = cutscene.totalXOffset;
      this.data[o + 23] = cutscene.totalYOffset;
      // flags
      this.data[o + 24] = e.useInvertFade ? 1 : 0;
      this.data[o + 25] = e.autoStretch ? 1 : 0;
      this.data[o + 26] = e.useDepthFade ? 1 : 0;
      this.data[o + 27] = units;
      // proj_params (z = proj[3][3]: 1 for orthographic, 0 for perspective)
      this.data[o + 28] = projA;
      this.data[o + 29] = projB;
      this.data[o + 30] = projW;
      this.data[o + 31] = 0;
    }

    this.device.queue.writeBuffer(
      this.uniformBuffer!,
      0,
      this.data.buffer,
      0,
      count * ENTRY_STRIDE_BYTES,
    );

    const pass = commandEncoder.beginRenderPass({
      label: 'cutscene_effect_pass',
      timestampWrites: this.gpuPassTimer.timestampWrites(commandEncoder, 'cutscene'),
      colorAttachments: [
        {
          view: colorTex.createView(),
          loadOp: 'load',
          storeOp: 'store',
        },
      ],
    });

    for (let i = 0; i < count; i++) {
      const e = cutscene.effectList[i];
      pass.setPipeline(e.option === 1 ? this.darkPipeline! : this.lightPipeline!);
      pass.setBindGroup(0, bindGroup, [i * ENTRY_STRIDE_BYTES]);
      pass.draw(6);
    }
    pass.end();
  }

  private ensurePipelines(): void {
    if (this.lightPipeline && this.darkPipeline) return;
    const device = this.device;
    const shaderModule = device.createShaderModule({
      label: 'cutscene_effect_shader',
      code: cutsceneEffectShader,
    });
    this.bindGroupLayout = device.createBindGroupLayout({
      label: 'cutscene_effect_bgl',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: UNIFORM_BIND_BYTES },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'depth' },
        },
      ],
    });
    const layout = device.createPipelineLayout({
      label: 'cutscene_effect_layout',
      bindGroupLayouts: [this.bindGroupLayout],
    });
    const makePipeline = (label: string, blend: GPUBlendState) =>
      device.createRenderPipeline({
        label,
        layout,
        vertex: { module: shaderModule, entryPoint: 'vs_main' },
        fragment: {
          module: shaderModule,
          entryPoint: 'fs_main',
          targets: [{ format: this.colorFormat, blend }],
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      });

    // Light option (0): Additive (One, One)
    this.lightPipeline = makePipeline('cutscene_effect_light', {
      color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
      alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
    });
    // Dark option (1): Multiply (DstColor, Zero)
    this.darkPipeline = makePipeline('cutscene_effect_dark', {
      color: { srcFactor: 'dst', dstFactor: 'zero', operation: 'add' },
      alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
    });
    this.uniformBuffer = device.createBuffer({
      label: 'cutscene_effect_uniforms',
      size: this.capacity * ENTRY_STRIDE_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }

  private ensureCapacity(required: number): void {
    if (required <= this.capacity) return;
    let next = this.capacity;
    while (next < required) next *= 2;
    this.capacity = next;
    this.data = new Float32Array(next * ENTRY_STRIDE_FLOATS);
    this.uniformBuffer?.destroy();
    this.uniformBuffer = this.device.createBuffer({
      label: 'cutscene_effect_uniforms',
      size: next * ENTRY_STRIDE_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    // Buffer changed, so recreate the bind group before drawing
    this.bindGroup = undefined;
  }

  private ensureBindGroup(): GPUBindGroup {
    const depth = this.targets.getSceneDepthTexture();
    if (this.bindGroup && this.boundDepth === depth) return this.bindGroup;
    this.bindGroup = this.device.createBindGroup({
      label: 'cutscene_effect_bg',
      layout: this.bindGroupLayout!,
      entries: [
        {
          binding: 0,
          resource: { buffer: this.uniformBuffer!, offset: 0, size: UNIFORM_BIND_BYTES },
        },
        { binding: 1, resource: depth.createView() },
      ],
    });
    this.boundDepth = depth;
    return this.bindGroup;
  }
}
