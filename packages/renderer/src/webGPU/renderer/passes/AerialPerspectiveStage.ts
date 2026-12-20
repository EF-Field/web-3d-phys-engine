import { mat4, vec3 } from 'gl-matrix';
import type { CameraData } from '../../../frame/types';
import { BindGroupManager } from '../../core/BindGroupManager';
import { Inject, ServiceTokens } from '../../core/decorators';
import { GPUPassTimer } from '../../core/GPUPassTimer';
import { RenderPipelineCache, RenderPipelineRequest } from '../../core/pipeline/PipelineCache';
import { getOrCreateShadingFrameBindGroupLayout } from '../../core/shadingResources';
import {
  AERIAL_PERSPECTIVE_SHADER,
  AERIAL_PERSPECTIVE_VOLUME_SHADER,
} from '../../core/shaders/create';
import { ShaderManager } from '../../core/shaders/ShaderManager';
import { WebGPUContext } from '../../core/WebGPUContext';
import {
  ATMOSPHERE_FLOATS,
  effectiveEnvironmentSource,
  packAtmosphere,
  sceneEnvironment,
} from '../sceneEnvironment';
import { sceneSettings } from '../sceneSettings';
import type { EnvironmentBakePass } from './EnvironmentBakePass';
import { sceneDepthCompare } from '../../../frame/sceneDepth';

// Froxels across the view, and slices from the camera out to MAX_DISTANCE_KM
const VOLUME_SIZE: [number, number, number] = [32, 32, 32];
const MAX_DISTANCE_KM = 32;
// struct AerialPerspective: the matrix, the camera row, the parameter row, the atmosphere
const UNIFORM_FLOATS = 16 + 4 + 4 + ATMOSPHERE_FLOATS;

/**
 * The air between the camera and the opaque scene, while the atmosphere is the environment
 * behind it (sceneEnvironment.background): a froxel volume over the camera's view filled each
 * frame from the atmosphere's tables (shaders/compute/aerial_perspective.wgsl), then a
 * fullscreen draw over the opaque scene that dims each surface by the air in front of it and adds
 * the light that air scatters toward the camera (shaders/passes/aerial_perspective.wgsl). Far
 * terrain fades into the horizon sky it stands against; a character a few metres away is left
 * as it is.
 */
export class AerialPerspectiveStage {
  private readonly pipelines = new RenderPipelineCache(() => this.device);
  private readonly uniforms = new Float32Array(UNIFORM_FLOATS);
  private readonly rotation = mat4.create();
  private readonly camera = vec3.create();
  private uniformBuffer?: GPUBuffer;
  private volume?: GPUTexture;
  private volumeView?: GPUTextureView;
  private kernel?: { pipeline: GPUComputePipeline; group: GPUBindGroup };
  private bindGroup?: GPUBindGroup;
  private layout?: GPUBindGroupLayout;
  // Groups 1 and 2 hold nothing, but a pipeline's every group must be bound
  private emptyLayout?: GPUBindGroupLayout;
  private emptyGroup?: GPUBindGroup;

  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.WEBGPU_CONTEXT) private accessor context!: WebGPUContext;
  @Inject(ServiceTokens.SHADER_MANAGER) private accessor shaderManager!: ShaderManager;
  @Inject(ServiceTokens.BIND_GROUP_MANAGER) private accessor bindGroupManager!: BindGroupManager;
  @Inject(ServiceTokens.GPU_PASS_TIMER) private accessor gpuPassTimer!: GPUPassTimer;

  constructor(private readonly environment: EnvironmentBakePass) {}

  /** Whether the frame has aerial perspective: the atmosphere is drawn behind the scene. */
  active(): boolean {
    return sceneEnvironment.background && effectiveEnvironmentSource() === 'procedural';
  }

  /** The volume: per froxel, the air's in-scattering (rgb) and mean transmittance (a). */
  getVolumeView(): GPUTextureView {
    this.ensureResources();
    this.volumeView ??= this.volume!.createView();
    return this.volumeView;
  }

  /** km: the distance the volume's last slice ends at. */
  maxDistance(): number {
    return MAX_DISTANCE_KM;
  }

  /** Fill the volume for the frame's camera, ahead of the forward pass. */
  compute(commandEncoder: GPUCommandEncoder, camera: CameraData): void {
    if (!this.active()) return;
    this.ensureResources();
    // Into the environment's frame, as env_dir turns world directions: about the up axis by
    // minus the environment's yaw
    mat4.fromYRotation(this.rotation, (-sceneEnvironment.yaw * Math.PI) / 180);
    const matrix = this.uniforms.subarray(0, 16);
    mat4.invert(matrix, camera.viewProjectionMatrix);
    mat4.multiply(matrix, this.rotation, matrix);
    vec3.transformMat4(this.camera, camera.position, this.rotation);
    this.uniforms.set([...this.camera, sceneSettings.worldUnitsPerMetre * 1000], 16);
    this.uniforms.set([MAX_DISTANCE_KM, 0, 0, 0], 20);
    packAtmosphere(
      sceneEnvironment.atmosphere,
      sceneSettings.lightDirection,
      this.uniforms.subarray(24),
    );
    this.device.queue.writeBuffer(this.uniformBuffer!, 0, this.uniforms);
    const kernel = this.ensureKernel();
    const pass = commandEncoder.beginComputePass({
      label: 'aerial_perspective_volume',
      timestampWrites: this.gpuPassTimer.timestampWrites(commandEncoder, 'aerialPerspective'),
    });
    pass.setPipeline(kernel.pipeline);
    pass.setBindGroup(0, kernel.group);
    pass.dispatchWorkgroups(Math.ceil(VOLUME_SIZE[0] / 8), Math.ceil(VOLUME_SIZE[1] / 8));
    pass.end();
  }

  /**
   * Draw the air over the opaque scene. The shading frame group's scene depth must hold the
   * whole opaque depth (SceneDepthResolvePass); the caller's encode-state cache is invalid
   * afterwards.
   */
  encode(renderPass: GPURenderPassEncoder, shadingFrameBindGroup: GPUBindGroup): void {
    renderPass.setPipeline(this.pipelines.get(this.pipelineRequest()));
    renderPass.setBindGroup(0, this.ensureBindGroup());
    this.emptyGroup ??= this.device.createBindGroup({
      label: 'aerial_perspective_empty',
      layout: this.emptyBindGroupLayout(),
      entries: [],
    });
    renderPass.setBindGroup(1, this.emptyGroup);
    renderPass.setBindGroup(2, this.emptyGroup);
    renderPass.setBindGroup(3, shadingFrameBindGroup);
    renderPass.draw(3);
  }

  private ensureResources(): void {
    if (this.uniformBuffer) return;
    this.uniformBuffer = this.device.createBuffer({
      label: 'aerial_perspective_uniforms',
      size: UNIFORM_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.volume = this.device.createTexture({
      label: 'aerial_perspective_volume',
      size: VOLUME_SIZE,
      dimension: '3d',
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
  }

  // The atmosphere's tables are allocated once, so the kernel's group is built once
  private ensureKernel(): NonNullable<AerialPerspectiveStage['kernel']> {
    if (this.kernel) return this.kernel;
    const atmosphere = this.environment.atmosphere;
    const pipeline = this.device.createComputePipeline({
      label: 'aerial_perspective_volume',
      layout: 'auto',
      compute: {
        module: this.shaderManager.getShaderModule(AERIAL_PERSPECTIVE_VOLUME_SHADER),
        entryPoint: 'cs_aerial_perspective',
      },
    });
    const group = this.device.createBindGroup({
      label: 'aerial_perspective_volume',
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer! } },
        { binding: 1, resource: atmosphere.getSampler() },
        { binding: 2, resource: atmosphere.getTransmittance() },
        { binding: 3, resource: atmosphere.getMultiscattering() },
        { binding: 4, resource: this.volume!.createView() },
      ],
    });
    this.kernel = { pipeline, group };
    return this.kernel;
  }

  private ensureBindGroup(): GPUBindGroup {
    this.ensureResources();
    this.bindGroup ??= this.device.createBindGroup({
      label: 'aerial_perspective_bind_group',
      layout: this.applyLayout(),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer! } },
        { binding: 1, resource: this.getVolumeView() },
        { binding: 2, resource: this.environment.atmosphere.getSampler() },
      ],
    });
    return this.bindGroup;
  }

  private applyLayout(): GPUBindGroupLayout {
    this.layout ??= this.device.createBindGroupLayout({
      label: 'aerial_perspective_bind_group_layout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float', viewDimension: '3d' },
        },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    return this.layout;
  }

  private emptyBindGroupLayout(): GPUBindGroupLayout {
    this.emptyLayout ??= this.device.createBindGroupLayout({
      label: 'aerial_perspective_empty',
      entries: [],
    });
    return this.emptyLayout;
  }

  private pipelineRequest(): RenderPipelineRequest {
    return {
      key: 'aerial_perspective',
      describe: () => {
        const module = this.shaderManager.getShaderModule(AERIAL_PERSPECTIVE_SHADER);
        const empty = this.emptyBindGroupLayout();
        return {
          label: 'aerial_perspective_pipeline',
          layout: this.device.createPipelineLayout({
            label: 'aerial_perspective_pipeline_layout',
            bindGroupLayouts: [
              this.applyLayout(),
              empty,
              empty,
              getOrCreateShadingFrameBindGroupLayout(this.bindGroupManager),
            ],
          }),
          vertex: { module, entryPoint: 'vs_main' },
          fragment: {
            module,
            entryPoint: 'fs_main',
            targets: [
              {
                format: this.context.getSceneColorFormat(),
                // L = L_surface · T + S, T as one minus the source alpha; the target's alpha kept
                blend: {
                  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                  alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
                },
              },
            ],
          },
          primitive: { topology: 'triangle-list' },
          // At the far plane, passing only where an opaque surface stands before it: the sky
          // carries its own atmosphere. Nothing is written
          depthStencil: {
            format: this.context.getDepthStencilFormat(),
            depthWriteEnabled: false,
            depthCompare: sceneDepthCompare('greater'),
            stencilWriteMask: 0,
          },
        };
      },
    };
  }
}
