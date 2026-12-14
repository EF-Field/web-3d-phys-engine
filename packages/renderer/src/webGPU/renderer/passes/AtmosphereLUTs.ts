import lutShader from '../../core/shaders/passes/atmosphere_luts.wgsl';
import { Inject, ServiceTokens } from '../../core/decorators';
import { GPUPassTimer } from '../../core/GPUPassTimer';
import { resolveShaderFragment } from '../../core/shaders/registry';
import { ATMOSPHERE_FLOATS } from '../sceneEnvironment';

const TRANSMITTANCE_SIZE: [number, number] = [256, 64];
const MULTISCATTERING_SIZE: [number, number] = [32, 32];
const SKY_VIEW_SIZE: [number, number] = [192, 108];
const FORMAT: GPUTextureFormat = 'rgba16float';

/**
 * The physical atmosphere's look-up tables (shaders/passes/atmosphere_luts.wgsl): transmittance,
 * multiple scattering and the sky from the observer. They hold one packed atmosphere
 * (sceneEnvironment.packAtmosphere) at a time; the environment bake encodes them anew with the
 * atmosphere it bakes, and the sky stage reads the same tables, so the sky drawn and the sky
 * baked are one.
 */
export class AtmosphereLUTs {
  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.GPU_PASS_TIMER) private accessor gpuPassTimer!: GPUPassTimer;

  private uniformBuffer?: GPUBuffer;
  private sampler?: GPUSampler;
  private transmittance?: GPUTexture;
  private multiscattering?: GPUTexture;
  private skyView?: GPUTexture;
  private transmittanceView?: GPUTextureView;
  private skyViewView?: GPUTextureView;
  private kernels?: {
    transmittance: { pipeline: GPUComputePipeline; group: GPUBindGroup };
    multiscattering: { pipeline: GPUComputePipeline; group: GPUBindGroup };
    skyView: { pipeline: GPUComputePipeline; group: GPUBindGroup };
  };

  getSkyView(): GPUTextureView {
    this.ensureResources();
    return this.skyViewView!;
  }

  getTransmittance(): GPUTextureView {
    this.ensureResources();
    return this.transmittanceView!;
  }

  getSampler(): GPUSampler {
    this.ensureResources();
    return this.sampler!;
  }

  getUniformBuffer(): GPUBuffer {
    this.ensureResources();
    return this.uniformBuffer!;
  }

  /** Fill the tables for `atmosphere` (struct Atmosphere, packed). */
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
  }

  private ensureResources(): void {
    if (this.uniformBuffer) return;
    this.uniformBuffer = this.device.createBuffer({
      label: 'atmosphere_uniforms',
      size: ATMOSPHERE_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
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
  }

  // Layouts are the kernels' own ('auto'): each binds only what it reads and the table it
  // writes, so no table is bound for reading and writing in one dispatch
  private ensureKernels(): NonNullable<AtmosphereLUTs['kernels']> {
    if (this.kernels) return this.kernels;
    const module = this.device.createShaderModule({
      label: 'atmosphere_luts',
      code: `${resolveShaderFragment('lighting/atmosphere.wgsl')}\n${lutShader}`,
    });
    const uniforms = { binding: 0, resource: { buffer: this.uniformBuffer! } };
    const sampler = { binding: 1, resource: this.sampler! };
    const transmittance = { binding: 2, resource: this.transmittanceView! };
    const multiscattering = { binding: 3, resource: this.multiscattering!.createView() };
    const kernel = (entryPoint: string, entries: GPUBindGroupEntry[], output: GPUTexture) => {
      const pipeline = this.device.createComputePipeline({
        label: `atmosphere_${entryPoint}`,
        layout: 'auto',
        compute: { module, entryPoint },
      });
      const group = this.device.createBindGroup({
        label: `atmosphere_${entryPoint}`,
        layout: pipeline.getBindGroupLayout(0),
        entries: [...entries, { binding: 4, resource: output.createView() }],
      });
      return { pipeline, group };
    };
    this.kernels = {
      transmittance: kernel('cs_transmittance', [uniforms], this.transmittance!),
      multiscattering: kernel(
        'cs_multiscattering',
        [uniforms, sampler, transmittance],
        this.multiscattering!,
      ),
      skyView: kernel(
        'cs_sky_view',
        [uniforms, sampler, transmittance, multiscattering],
        this.skyView!,
      ),
    };
    return this.kernels;
  }
}
