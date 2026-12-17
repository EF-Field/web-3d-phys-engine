import { mat4, vec3 } from 'gl-matrix';
import type { CameraData } from '../../../frame/types';
import { Inject, ServiceTokens } from '../../core/decorators';
import { GPUPassTimer } from '../../core/GPUPassTimer';
import { CLOUDS_SHADER } from '../../core/shaders/create';
import { ShaderManager } from '../../core/shaders/ShaderManager';
import {
  ATMOSPHERE_FLOATS,
  CLOUD_LAYER_FLOATS,
  packAtmosphere,
  packCloudLayer,
  sceneEnvironment,
} from '../sceneEnvironment';
import { sceneSettings } from '../sceneSettings';
import type { AerialPerspectiveStage } from './AerialPerspectiveStage';
import type { CloudNoise, CloudNoiseTextures } from './CloudNoise';
import type { EnvironmentBakePass } from './EnvironmentBakePass';

// The share of last frame's clouds each frame keeps: the march's noise settles over about ten
// frames, and a change of the layer shows within a few
const HISTORY_WEIGHT = 0.9;
// struct Clouds: two matrices, the camera row, the frame row, the layer, the atmosphere
const UNIFORM_FLOATS = 16 + 16 + 4 + 4 + CLOUD_LAYER_FLOATS + ATMOSPHERE_FLOATS;

interface CloudTargets {
  width: number;
  height: number;
  output: GPUTexture;
  history: GPUTexture;
  outputView: GPUTextureView;
  group?: GPUBindGroup;
}

/**
 * The cloud layer of the atmosphere (sceneEnvironment.clouds) over the camera's view, while the
 * atmosphere is drawn behind the scene: a march through the layer at half the scene's
 * resolution each frame (shaders/compute/clouds.wgsl), blended with the last frame's result,
 * which the sky stage lays over the sky, shaped by the shared cloud noise (CloudNoise).
 */
export class CloudStage {
  private readonly uniforms = new Float32Array(UNIFORM_FLOATS);
  private readonly rotation = mat4.create();
  private readonly camera = vec3.create();
  private readonly viewProj = mat4.create();
  private uniformBuffer?: GPUBuffer;
  private pipeline?: GPUComputePipeline;
  private layout?: GPUBindGroupLayout;
  private targets?: CloudTargets;
  // Whether the history holds the clouds of the view the last frame's matrix describes
  private historyValid = false;
  private historyYaw = 0;
  private frame = 0;
  private drawn = false;

  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.SHADER_MANAGER) private accessor shaderManager!: ShaderManager;
  @Inject(ServiceTokens.GPU_PASS_TIMER) private accessor gpuPassTimer!: GPUPassTimer;

  constructor(
    private readonly environment: EnvironmentBakePass,
    private readonly aerial: AerialPerspectiveStage,
    private readonly noise: CloudNoise,
  ) {}

  /** Whether the cloud map holds this frame's clouds. */
  visible(): boolean {
    return this.drawn;
  }

  /** The clouds over the view; a 1×1 clear map until the first march. */
  getView(): GPUTextureView {
    return this.ensureTargets(this.targets?.width ?? 1, this.targets?.height ?? 1).outputView;
  }

  /**
   * March the clouds for the frame's camera at `time` seconds of the wind, ahead of the forward
   * pass and after the aerial perspective volume, which they read. `width` × `height` is the
   * scene's size.
   */
  compute(
    commandEncoder: GPUCommandEncoder,
    camera: CameraData,
    width: number,
    height: number,
    time: number,
  ): void {
    const layer = sceneEnvironment.clouds;
    this.drawn = this.aerial.active() && layer.enabled && layer.coverage > 0;
    if (!this.drawn) {
      this.historyValid = false;
      return;
    }
    const targets = this.ensureTargets(Math.ceil(width / 2), Math.ceil(height / 2));
    const noise = this.noise.get(commandEncoder);
    if (sceneEnvironment.yaw !== this.historyYaw) this.historyValid = false;
    this.historyYaw = sceneEnvironment.yaw;

    // The environment's frame, as the aerial perspective's
    mat4.fromYRotation(this.rotation, (-sceneEnvironment.yaw * Math.PI) / 180);
    const uniforms = this.uniforms;
    // Last frame's view-projection is still in the buffer's second matrix
    const inverse = uniforms.subarray(0, 16);
    mat4.invert(inverse, camera.viewProjectionMatrix);
    mat4.multiply(inverse, this.rotation, inverse);
    vec3.transformMat4(this.camera, camera.position, this.rotation);
    uniforms.set([...this.camera, sceneSettings.worldUnitsPerMetre * 1000], 32);
    uniforms.set(
      [this.frame++, this.historyValid ? HISTORY_WEIGHT : 0, this.aerial.maxDistance(), 0],
      36,
    );
    packCloudLayer(layer, time, uniforms.subarray(40, 40 + CLOUD_LAYER_FLOATS));
    packAtmosphere(
      sceneEnvironment.atmosphere,
      sceneSettings.lightDirection,
      uniforms.subarray(40 + CLOUD_LAYER_FLOATS),
    );
    this.device.queue.writeBuffer(this.ensureUniforms(), 0, uniforms);

    const pass = commandEncoder.beginComputePass({
      label: 'clouds',
      timestampWrites: this.gpuPassTimer.timestampWrites(commandEncoder, 'clouds'),
    });
    pass.setPipeline(this.ensurePipeline());
    pass.setBindGroup(0, this.ensureGroup(targets, noise));
    pass.dispatchWorkgroups(Math.ceil(targets.width / 8), Math.ceil(targets.height / 8));
    pass.end();
    commandEncoder.copyTextureToTexture({ texture: targets.output }, { texture: targets.history }, [
      targets.width,
      targets.height,
    ]);

    // This frame's view-projection in the environment's frame, for the next frame's history:
    // the world one with the rotation undone
    mat4.invert(this.viewProj, this.rotation);
    mat4.multiply(uniforms.subarray(16, 32), camera.viewProjectionMatrix, this.viewProj);
    this.historyValid = true;
  }

  private ensureTargets(width: number, height: number): CloudTargets {
    if (this.targets && this.targets.width === width && this.targets.height === height) {
      return this.targets;
    }
    this.targets?.output.destroy();
    this.targets?.history.destroy();
    const create = (label: string, usage: number) =>
      this.device.createTexture({ label, size: [width, height], format: 'rgba16float', usage });
    const output = create(
      'clouds',
      GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    );
    const history = create(
      'clouds_history',
      GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    );
    this.targets = { width, height, output, history, outputView: output.createView() };
    this.historyValid = false;
    return this.targets;
  }

  private ensureUniforms(): GPUBuffer {
    this.uniformBuffer ??= this.device.createBuffer({
      label: 'clouds_uniforms',
      size: UNIFORM_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    return this.uniformBuffer;
  }

  // Explicit, not 'auto': the march declares the atmosphere's multiple scattering
  // table with the shared scattering fragment without reading it, and an 'auto' layout would
  // leave that binding out
  private marchLayout(): GPUBindGroupLayout {
    const texture = (binding: number, viewDimension: GPUTextureViewDimension = '2d') => ({
      binding,
      visibility: GPUShaderStage.COMPUTE,
      texture: { sampleType: 'float' as const, viewDimension },
    });
    const sampler = (binding: number) => ({
      binding,
      visibility: GPUShaderStage.COMPUTE,
      sampler: { type: 'filtering' as const },
    });
    this.layout ??= this.device.createBindGroupLayout({
      label: 'clouds',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        sampler(1),
        texture(2, '3d'),
        texture(3, '3d'),
        texture(4),
        sampler(5),
        texture(6),
        texture(7),
        texture(8),
        texture(9, '3d'),
        texture(10),
        {
          binding: 11,
          visibility: GPUShaderStage.COMPUTE,
          storageTexture: { access: 'write-only', format: 'rgba16float' },
        },
      ],
    });
    return this.layout;
  }

  private ensurePipeline(): GPUComputePipeline {
    this.pipeline ??= this.device.createComputePipeline({
      label: 'clouds',
      layout: this.device.createPipelineLayout({
        label: 'clouds',
        bindGroupLayouts: [this.marchLayout()],
      }),
      compute: {
        module: this.shaderManager.getShaderModule(CLOUDS_SHADER),
        entryPoint: 'cs_clouds',
      },
    });
    return this.pipeline;
  }

  // The tables, the noise and the aerial volume live as long as the stage: the group changes
  // only with the targets' size
  private ensureGroup(targets: CloudTargets, noise: CloudNoiseTextures): GPUBindGroup {
    if (targets.group) return targets.group;
    const atmosphere = this.environment.atmosphere;
    targets.group = this.device.createBindGroup({
      label: 'clouds',
      layout: this.marchLayout(),
      entries: [
        { binding: 0, resource: { buffer: this.ensureUniforms() } },
        { binding: 1, resource: noise.sampler },
        { binding: 2, resource: noise.shape.createView() },
        { binding: 3, resource: noise.detail.createView() },
        { binding: 4, resource: noise.weather.createView() },
        { binding: 5, resource: atmosphere.getSampler() },
        { binding: 6, resource: atmosphere.getTransmittance() },
        { binding: 7, resource: atmosphere.getMultiscattering() },
        { binding: 8, resource: atmosphere.getSkyView() },
        { binding: 9, resource: this.aerial.getVolumeView() },
        { binding: 10, resource: targets.history.createView() },
        { binding: 11, resource: targets.outputView },
      ],
    });
    return targets.group;
  }
}
