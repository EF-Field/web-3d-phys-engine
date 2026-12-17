import { Inject, ServiceTokens } from '../../core/decorators';
import { GPUPassTimer } from '../../core/GPUPassTimer';
import { ATMOSPHERE_LUTS_SHADER } from '../../core/shaders/create';
import { ShaderManager } from '../../core/shaders/ShaderManager';
import { ATMOSPHERE_FLOATS, KEY_LIGHT_REFERENCE, packAtmosphere } from '../sceneEnvironment';

const TRANSMITTANCE_SIZE: [number, number] = [256, 64];
const MULTISCATTERING_SIZE: [number, number] = [32, 32];
const SKY_VIEW_SIZE: [number, number] = [192, 108];
const FORMAT: GPUTextureFormat = 'rgba16float';
// struct key_light: two vec4s
const KEY_LIGHT_BYTES = 32;

/**
 * The physical atmosphere's look-up tables (shaders/compute/atmosphere_luts.wgsl): transmittance,
 * multiple scattering and the sky from the observer. They hold one packed atmosphere
 * (sceneEnvironment.packAtmosphere) at a time; the environment bake encodes them anew with the
 * atmosphere it bakes, and the sky stage reads the same tables, so the sky drawn and the sky
 * baked are one. With them it measures the key light: the sunlight the atmosphere lets through,
 * relative to the reference sun's (sceneEnvironment.KEY_LIGHT_REFERENCE).
 */
export class AtmosphereLUTs {
  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.GPU_PASS_TIMER) private accessor gpuPassTimer!: GPUPassTimer;
  @Inject(ServiceTokens.SHADER_MANAGER) private accessor shaderManager!: ShaderManager;

  private uniformBuffer?: GPUBuffer;
  private referenceBuffer?: GPUBuffer;
  private keyLightBuffer?: GPUBuffer;
  // The key light of the last measurement read back, per channel; the reference sun's is 1
  private readonly keyLightColor: [number, number, number] = [1, 1, 1];
  private sampler?: GPUSampler;
  private transmittance?: GPUTexture;
  private multiscattering?: GPUTexture;
  private skyView?: GPUTexture;
  private transmittanceView?: GPUTextureView;
  private skyViewView?: GPUTextureView;
  private multiscatteringView?: GPUTextureView;
  private kernels?: {
    transmittance: { pipeline: GPUComputePipeline; group: GPUBindGroup };
    multiscattering: { pipeline: GPUComputePipeline; group: GPUBindGroup };
    skyView: { pipeline: GPUComputePipeline; group: GPUBindGroup };
    keyLight: { pipeline: GPUComputePipeline; group: GPUBindGroup };
  };

  getSkyView(): GPUTextureView {
    this.ensureResources();
    return this.skyViewView!;
  }

  getTransmittance(): GPUTextureView {
    this.ensureResources();
    return this.transmittanceView!;
  }

  getMultiscattering(): GPUTextureView {
    this.ensureResources();
    return this.multiscatteringView!;
  }

  getSampler(): GPUSampler {
    this.ensureResources();
    return this.sampler!;
  }

  getUniformBuffer(): GPUBuffer {
    this.ensureResources();
    return this.uniformBuffer!;
  }

  /** The key light of the atmosphere last encoded, as far as it has been read back. */
  getKeyLight(): readonly [number, number, number] {
    return this.keyLightColor;
  }

  /** Fill the tables for `atmosphere` (struct Atmosphere, packed) and measure its key light. */
  encode(commandEncoder: GPUCommandEncoder, atmosphere: Float32Array<ArrayBuffer>): void {
    this.ensureResources();
    this.device.queue.writeBuffer(this.uniformBuffer!, 0, atmosphere);
    const kernels = this.ensureKernels();
    const pass = commandEncoder.beginComputePass({
      label: 'atmosphere_luts',
      timestampWrites: this.gpuPassTimer.timestampWrites(commandEncoder, 'atmosphereLUTs'),
    });
    pass.setPipeline(kernels.transmittance.pipeline);
    pass.setBindGroup(0, kernels.transmittance.group);
    pass.dispatchWorkgroups(
      Math.ceil(TRANSMITTANCE_SIZE[0] / 8),
      Math.ceil(TRANSMITTANCE_SIZE[1] / 8),
    );
    // One workgroup per texel: its threads are the directions the texel integrates over
    pass.setPipeline(kernels.multiscattering.pipeline);
    pass.setBindGroup(0, kernels.multiscattering.group);
    pass.dispatchWorkgroups(MULTISCATTERING_SIZE[0], MULTISCATTERING_SIZE[1]);
    pass.setPipeline(kernels.skyView.pipeline);
    pass.setBindGroup(0, kernels.skyView.group);
    pass.dispatchWorkgroups(Math.ceil(SKY_VIEW_SIZE[0] / 8), Math.ceil(SKY_VIEW_SIZE[1] / 8));
    pass.end();
    this.measureKeyLight(kernels.keyLight);
  }

  // Its own submission, so the read-back can be mapped as soon as it is queued; it integrates
  // the air itself and reads no table, so it needs nothing of the frame's encoder
  private measureKeyLight(kernel: { pipeline: GPUComputePipeline; group: GPUBindGroup }): void {
    const staging = this.device.createBuffer({
      label: 'atmosphere_key_light_readback',
      size: KEY_LIGHT_BYTES,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const encoder = this.device.createCommandEncoder({ label: 'atmosphere_key_light' });
    const pass = encoder.beginComputePass({ label: 'atmosphere_key_light' });
    pass.setPipeline(kernel.pipeline);
    pass.setBindGroup(0, kernel.group);
    pass.dispatchWorkgroups(1);
    pass.end();
    encoder.copyBufferToBuffer(this.keyLightBuffer!, 0, staging, 0, KEY_LIGHT_BYTES);
    this.device.queue.submit([encoder.finish()]);
    // Read-backs resolve in submission order, so the last one written is the newest atmosphere's
    staging.mapAsync(GPUMapMode.READ).then(
      () => {
        const light = new Float32Array(staging.getMappedRange());
        for (let i = 0; i < 3; i++) this.keyLightColor[i] = light[i] / light[4 + i];
        staging.unmap();
        staging.destroy();
      },
      // Device loss: the buffer goes with the device
      () => undefined,
    );
  }

  private ensureResources(): void {
    if (this.uniformBuffer) return;
    this.uniformBuffer = this.device.createBuffer({
      label: 'atmosphere_uniforms',
      size: ATMOSPHERE_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.referenceBuffer = this.device.createBuffer({
      label: 'atmosphere_key_light_reference',
      size: ATMOSPHERE_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(
      this.referenceBuffer,
      0,
      packAtmosphere(KEY_LIGHT_REFERENCE.atmosphere, KEY_LIGHT_REFERENCE.sunDirection),
    );
    this.keyLightBuffer = this.device.createBuffer({
      label: 'atmosphere_key_light',
      size: KEY_LIGHT_BYTES,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    this.sampler = this.device.createSampler({
      label: 'atmosphere_lut_sampler',
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
    const table = (label: string, size: [number, number]): GPUTexture =>
      this.device.createTexture({
        label,
        size,
        format: FORMAT,
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
      });
    this.transmittance = table('atmosphere_transmittance', TRANSMITTANCE_SIZE);
    this.multiscattering = table('atmosphere_multiscattering', MULTISCATTERING_SIZE);
    this.skyView = table('atmosphere_sky_view', SKY_VIEW_SIZE);
    this.transmittanceView = this.transmittance.createView();
    this.skyViewView = this.skyView.createView();
    this.multiscatteringView = this.multiscattering.createView();
  }

  // Layouts are the kernels' own ('auto'): each binds only what it reads and the table it
  // writes, so no table is bound for reading and writing in one dispatch
  private ensureKernels(): NonNullable<AtmosphereLUTs['kernels']> {
    if (this.kernels) return this.kernels;
    const module = this.shaderManager.getShaderModule(ATMOSPHERE_LUTS_SHADER);
    const uniforms = { binding: 0, resource: { buffer: this.uniformBuffer! } };
    const sampler = { binding: 1, resource: this.sampler! };
    const transmittance = { binding: 2, resource: this.transmittanceView! };
    const multiscattering = { binding: 3, resource: this.multiscatteringView! };
    const kernel = (entryPoint: string, entries: GPUBindGroupEntry[]) => {
      const pipeline = this.device.createComputePipeline({
        label: `atmosphere_${entryPoint}`,
        layout: 'auto',
        compute: { module, entryPoint },
      });
      const group = this.device.createBindGroup({
        label: `atmosphere_${entryPoint}`,
        layout: pipeline.getBindGroupLayout(0),
        entries,
      });
      return { pipeline, group };
    };
    const output = (table: GPUTexture) => ({ binding: 4, resource: table.createView() });
    this.kernels = {
      transmittance: kernel('cs_transmittance', [uniforms, output(this.transmittance!)]),
      multiscattering: kernel('cs_multiscattering', [
        uniforms,
        sampler,
        transmittance,
        output(this.multiscattering!),
      ]),
      skyView: kernel('cs_sky_view', [
        uniforms,
        sampler,
        transmittance,
        multiscattering,
        output(this.skyView!),
      ]),
      keyLight: kernel('cs_key_light', [
        uniforms,
        { binding: 5, resource: { buffer: this.referenceBuffer! } },
        { binding: 6, resource: { buffer: this.keyLightBuffer! } },
      ]),
    };
    return this.kernels;
  }
}
