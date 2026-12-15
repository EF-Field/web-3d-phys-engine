import { Inject, ServiceTokens } from '../../core/decorators';
import { CLOUD_NOISE_SHADER } from '../../core/shaders/create';
import { ShaderManager } from '../../core/shaders/ShaderManager';

const SHAPE_SIZE = 128;
const DETAIL_SIZE = 32;
const WEATHER_SIZE = 256;

export interface CloudNoiseTextures {
  // r: the base shape, gba: cellular noise at three frequencies that erodes it
  shape: GPUTexture;
  // rgb: cellular noise at three frequencies that erodes the edges
  detail: GPUTexture;
  // r: where there are clouds, g: what kind
  weather: GPUTexture;
  // Linear and repeating: every texture tiles
  sampler: GPUSampler;
}

/**
 * The tiling noise clouds and fog are shaped by (shaders/compute/cloud_noise.wgsl), about 9 MB,
 * filled on the first frame anything asks for it and kept.
 */
export class CloudNoise {
  private textures?: CloudNoiseTextures;

  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.SHADER_MANAGER) private accessor shaderManager!: ShaderManager;

  /** The textures; the first call records their filling into `commandEncoder`. */
  get(commandEncoder: GPUCommandEncoder): CloudNoiseTextures {
    if (this.textures) return this.textures;
    const volume = (label: string, size: number) =>
      this.device.createTexture({
        label,
        size: [size, size, size],
        dimension: '3d',
        format: 'rgba8unorm',
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
      });
    const shape = volume('cloud_shape', SHAPE_SIZE);
    const detail = volume('cloud_detail', DETAIL_SIZE);
    const weather = this.device.createTexture({
      label: 'cloud_weather',
      size: [WEATHER_SIZE, WEATHER_SIZE],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    const sampler = this.device.createSampler({
      label: 'cloud_noise_sampler',
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      addressModeW: 'repeat',
    });
    this.textures = { shape, detail, weather, sampler };

    const module = this.shaderManager.getShaderModule(CLOUD_NOISE_SHADER);
    const pass = commandEncoder.beginComputePass({ label: 'cloud_noise' });
    const fill = (entryPoint: string, target: GPUTexture, binding: number, groups: number[]) => {
      const pipeline = this.device.createComputePipeline({
        label: entryPoint,
        layout: 'auto',
        compute: { module, entryPoint },
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(
        0,
        this.device.createBindGroup({
          label: entryPoint,
          layout: pipeline.getBindGroupLayout(0),
          entries: [{ binding, resource: target.createView() }],
        }),
      );
      pass.dispatchWorkgroups(groups[0], groups[1], groups[2]);
    };
    fill('cs_cloud_shape', shape, 0, [SHAPE_SIZE / 4, SHAPE_SIZE / 4, SHAPE_SIZE / 4]);
    fill('cs_cloud_detail', detail, 1, [DETAIL_SIZE / 4, DETAIL_SIZE / 4, DETAIL_SIZE / 4]);
    fill('cs_cloud_weather', weather, 2, [WEATHER_SIZE / 8, WEATHER_SIZE / 8, 1]);
    pass.end();
    return this.textures;
  }
}
