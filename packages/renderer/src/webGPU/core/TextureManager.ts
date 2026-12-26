import { Inject, Injectable, SmartResource } from './decorators';
import { ServiceTokens } from './decorators/DIContainer';
import { storedResource, storeOf } from './decorators/resourceStore';
import { type ResourceId, type ResourceRef, persistent } from './resourceGraph';
import { WebGPUResourceManager } from './ResourceManager';
import { ResourceType, SamplerDescriptor, TextureDescriptor } from './types';

import mipmapShader from './shaders/passes/mipmap.wgsl';
import { compressedTextureFormat, type CompressedTexture } from '../../assets/ktx2/types';
import type { RawTexture } from '../../assets/rawTexture';

type SamplerId = 'linear' | 'nearest' | 'clamp';

/** A black cubemap, for what samples one a draw does not have. */
export const DEFAULT_CUBE_TEXTURE_ID = 'default_black_cube';
/** The same for a 3D texture. */
export const DEFAULT_VOLUME_TEXTURE_ID = 'default_black_volume';

// A texture's own sampler state, as Unity's importer stores it (Texture2D m_TextureSettings):
// wrapU / wrapV are TextureWrapMode (0 repeat, 1 clamp, 2 mirror, 3 mirror once), filterMode is
// FilterMode (0 point, 1 bilinear, 2 trilinear), aniso the anisotropic level.
export interface UnitySamplerState {
  wrapU: number;
  wrapV: number;
  filterMode: number;
  aniso: number;
}

const UNITY_ADDRESS_MODES: Readonly<Record<number, GPUAddressMode>> = {
  0: 'repeat',
  1: 'clamp-to-edge',
  2: 'mirror-repeat',
};

function unityAddressMode(wrap: number): GPUAddressMode {
  const mode = UNITY_ADDRESS_MODES[wrap];
  if (!mode) throw new Error(`TextureManager: Unity TextureWrapMode ${wrap} has no address mode`);
  return mode;
}

// WebGPU clamps to the adapter's maximum; 16 is the ceiling every desktop GPU supports.
const SURFACE_MAX_ANISOTROPY = 16;

@Injectable(ServiceTokens.TEXTURE_MANAGER)
export class TextureManager {
  @Inject(ServiceTokens.RESOURCE_MANAGER)
  private accessor resourceManager!: WebGPUResourceManager;

  @Inject(ServiceTokens.WEBGPU_DEVICE)
  private accessor device!: GPUDevice;

  private unitySamplers: Map<string, GPUSampler> = new Map();

  // Mip generation: one pipeline per texture format, sharing a layout and a clamp sampler
  private mipPipelines: Map<GPUTextureFormat, GPURenderPipeline> = new Map();
  private mipBindGroupLayout?: GPUBindGroupLayout;
  private mipSampler?: GPUSampler;
  private mipShader?: GPUShaderModule;

  async initialize(): Promise<void> {
    this.createSamplers();
  }

  // The two surface samplers filter anisotropically: a mesh texture seen at a slant (a sleeve,
  // the back of a gloved hand) otherwise drops to the mip its SHORT footprint axis needs, and
  // fine surface detail — leather grain, weave — blurs away well before the surface is far.
  private createSamplers() {
    this.createSampler(persistent('linear'), {
      id: 'linear_sampler',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      addressMode: 'repeat',
      maxAnisotropy: SURFACE_MAX_ANISOTROPY,
    });
    this.createSampler(persistent('nearest'), {
      id: 'nearest_sampler',
      magFilter: 'nearest',
      minFilter: 'nearest',
      addressMode: 'clamp-to-edge',
    });
    this.createSampler(persistent('clamp'), {
      id: 'clamp_sampler',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      addressMode: 'clamp-to-edge',
      maxAnisotropy: SURFACE_MAX_ANISOTROPY,
    });
  }

  getSampler(id: SamplerId): GPUSampler {
    return storedResource<GPUSampler>(this, id)!;
  }

  // A sampler for a texture's Unity import settings, one per distinct state. Unity's bilinear
  // filter samples the nearest mip, trilinear blends two; anisotropy is the texture's own level
  // (WebGPU accepts it only with every filter linear, as Unity applies it only when filtering).
  // Mirror once has no WebGPU address mode; no exported texture uses it on U or V.
  getUnitySampler(state: UnitySamplerState): GPUSampler {
    const key = `${state.wrapU}/${state.wrapV}/${state.filterMode}/${state.aniso}`;
    let sampler = this.unitySamplers.get(key);
    if (!sampler) {
      const filter: GPUFilterMode = state.filterMode === 0 ? 'nearest' : 'linear';
      const mipmapFilter: GPUMipmapFilterMode = state.filterMode === 2 ? 'linear' : 'nearest';
      sampler = this.device.createSampler({
        addressModeU: unityAddressMode(state.wrapU),
        addressModeV: unityAddressMode(state.wrapV),
        magFilter: filter,
        minFilter: filter,
        mipmapFilter,
        maxAnisotropy:
          filter === 'linear' && mipmapFilter === 'linear' ? Math.max(1, state.aniso) : 1,
        label: `unity_sampler:${key}`,
      });
      this.unitySamplers.set(key, sampler);
    }
    return sampler;
  }

  getTexture(id: ResourceRef): GPUTexture | undefined {
    return storedResource<GPUTexture>(this, id);
  }

  /** A view of `texture` that a bind group needing it records as needing the texture. */
  viewOf(texture: GPUTexture, dimension?: GPUTextureViewDimension): GPUTextureView {
    const view = texture.createView({ dimension });
    const id = this.resourceManager.graph.idOf(texture);
    if (id !== undefined) this.resourceManager.graph.alias(view, id);
    return view;
  }

  @SmartResource(ResourceType.SAMPLER, {
    cache: true,
  })
  createSampler(id: ResourceId, descriptor: SamplerDescriptor): GPUSampler {
    const sampler = this.device.createSampler({
      addressModeU: descriptor.addressMode,
      addressModeV: descriptor.addressMode,
      addressModeW: descriptor.addressMode,
      magFilter: descriptor.magFilter,
      minFilter: descriptor.minFilter,
      mipmapFilter: descriptor.mipmapFilter ?? 'nearest',
      maxAnisotropy: descriptor.maxAnisotropy ?? 1,
      label: id.id,
    });
    return sampler;
  }

  updateTexture(id: string, data: ImageData | Uint8Array, width: number, height: number): void {
    const texture = this.getTexture(id);
    if (!texture) throw new Error(`TextureManager: no texture ${id} to update`);
    if (data instanceof ImageData) {
      this.device.queue.copyExternalImageToTexture(
        { source: data },
        { texture },
        { width, height },
      );
    } else {
      this.device.queue.writeTexture(
        { texture },
        data.buffer,
        { bytesPerRow: data.byteLength },
        { width, height },
      );
    }
    this.generateMipmaps(texture);
  }

  @SmartResource(ResourceType.TEXTURE, {
    cache: true,
  })
  createTexture(id: ResourceId, descriptor: TextureDescriptor): GPUTexture {
    // A sampled texture gets its whole mip chain: without it every material map is minified
    // by point-picking texels, which on a 2k weave or normal map is the moire that crawls
    // while a character moves (TAA hides it only while nothing moves). The chain is filled
    // by rendering each level from the one above, so the texture is also a color attachment.
    const mipLevelCount =
      descriptor.mipmaps === false ? 1 : mipLevelCountFor(descriptor.width, descriptor.height);
    const texture = this.device.createTexture({
      size: { width: descriptor.width, height: descriptor.height },
      format: descriptor.format,
      usage:
        mipLevelCount > 1 ? descriptor.usage | GPUTextureUsage.RENDER_ATTACHMENT : descriptor.usage,
      mipLevelCount,
      label: id.id,
    });

    if (descriptor.initialData) {
      this.device.queue.copyExternalImageToTexture(
        { source: descriptor.initialData },
        { texture },
        { width: descriptor.width, height: descriptor.height },
      );
      this.generateMipmaps(texture);
    }

    return texture;
  }

  /** A texture from its texels (assets/rawTexture), one level, never filtered. */
  @SmartResource(ResourceType.TEXTURE, {
    cache: true,
  })
  createRawTexture(id: ResourceId, source: RawTexture): GPUTexture {
    const depthOrArrayLayers = source.depth ?? (source.cube ? 6 : 1);
    const mipLevelCount = source.levels ?? 1;
    const texture = this.device.createTexture({
      size: { width: source.width, height: source.height, depthOrArrayLayers },
      dimension: source.depth === undefined ? '2d' : '3d',
      format: source.format,
      mipLevelCount,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      label: id.id,
    });
    let offset = 0;
    for (let mipLevel = 0; mipLevel < mipLevelCount; mipLevel++) {
      const width = Math.max(1, source.width >> mipLevel);
      const height = Math.max(1, source.height >> mipLevel);
      const bytesPerRow = width * source.bytesPerTexel;
      this.device.queue.writeTexture(
        { texture, mipLevel },
        source.data,
        { offset, bytesPerRow, rowsPerImage: height },
        { width, height, depthOrArrayLayers },
      );
      offset += bytesPerRow * height * depthOrArrayLayers;
    }
    return texture;
  }

  /**
   * A texture from transcoded block data (assets/ktx2): every mip level comes with the file,
   * so nothing is rendered into it. A level smaller than a block is still one whole block in
   * the data, which is the extent WebGPU copies for it (its physical size).
   */
  @SmartResource(ResourceType.TEXTURE, {
    cache: true,
  })
  createCompressedTexture(id: ResourceId, source: CompressedTexture, srgb: boolean): GPUTexture {
    const texture = this.device.createTexture({
      size: { width: source.width, height: source.height },
      format: compressedTextureFormat(source.target, srgb),
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      mipLevelCount: source.levels.length,
      label: id.id,
    });
    source.levels.forEach((data, level) => {
      const blocksWide = Math.ceil(Math.max(1, source.width >> level) / 4);
      const blocksHigh = Math.ceil(Math.max(1, source.height >> level) / 4);
      this.device.queue.writeTexture(
        { texture, mipLevel: level },
        data,
        { bytesPerRow: blocksWide * 16, rowsPerImage: blocksHigh },
        { width: blocksWide * 4, height: blocksHigh * 4 },
      );
    });
    return texture;
  }

  /**
   * A 2D array texture with one layer per image (all of one size), with its mip chain. Not
   * registered: the caller owns it and destroys it when it replaces the images.
   */
  createArrayTexture(
    label: string,
    images: readonly ImageData[],
    format: GPUTextureFormat,
  ): GPUTexture {
    const { width, height } = images[0];
    const texture = this.device.createTexture({
      label,
      size: { width, height, depthOrArrayLayers: images.length },
      format,
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT,
      mipLevelCount: mipLevelCountFor(width, height),
    });
    images.forEach((image, layer) => {
      if (image.width !== width || image.height !== height) {
        throw new Error(
          `${label}: layer ${layer} is ${image.width}x${image.height}, not ${width}x${height}`,
        );
      }
      this.device.queue.copyExternalImageToTexture(
        { source: image },
        { texture, origin: { x: 0, y: 0, z: layer } },
        { width, height },
      );
    });
    this.generateMipmaps(texture);
    return texture;
  }

  // Fills levels 1..n of a texture from level 0 (shaders/passes/mipmap.wgsl), one render pass
  // per level and array layer, submitted at once. Sampling the source view of an sRGB format
  // decodes and the target view re-encodes, so color maps average in linear light like Unity's
  // importer does.
  generateMipmaps(texture: GPUTexture): void {
    if (texture.mipLevelCount <= 1) {
      return;
    }
    const pipeline = this.mipPipeline(texture.format);
    const encoder = this.device.createCommandEncoder({ label: `mipmaps_${texture.label}` });
    for (let layer = 0; layer < texture.depthOrArrayLayers; layer++) {
      const levelView = (level: number) =>
        texture.createView({
          dimension: '2d',
          baseMipLevel: level,
          mipLevelCount: 1,
          baseArrayLayer: layer,
          arrayLayerCount: 1,
        });
      for (let level = 1; level < texture.mipLevelCount; level++) {
        const bindGroup = this.device.createBindGroup({
          label: `mipmaps_${texture.label}_${layer}_${level}`,
          layout: this.mipBindGroupLayout!,
          entries: [
            { binding: 0, resource: levelView(level - 1) },
            { binding: 1, resource: this.mipSampler! },
          ],
        });
        const pass = encoder.beginRenderPass({
          label: `mipmaps_${texture.label}_${layer}_${level}`,
          colorAttachments: [
            {
              view: levelView(level),
              loadOp: 'clear',
              storeOp: 'store',
              clearValue: [0, 0, 0, 0],
            },
          ],
        });
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bindGroup);
        pass.draw(3);
        pass.end();
      }
    }
    this.device.queue.submit([encoder.finish()]);
  }

  private mipPipeline(format: GPUTextureFormat): GPURenderPipeline {
    const existing = this.mipPipelines.get(format);
    if (existing) {
      return existing;
    }
    if (!this.mipShader) {
      this.mipShader = this.device.createShaderModule({
        label: 'mipmap_shader',
        code: mipmapShader,
      });
      this.mipBindGroupLayout = this.device.createBindGroupLayout({
        label: 'mipmap_bind_group_layout',
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        ],
      });
      this.mipSampler = this.device.createSampler({
        label: 'mipmap_sampler',
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
    }
    const pipeline = this.device.createRenderPipeline({
      label: `mipmap_pipeline_${format}`,
      layout: this.device.createPipelineLayout({
        label: 'mipmap_pipeline_layout',
        bindGroupLayouts: [this.mipBindGroupLayout!],
      }),
      vertex: { module: this.mipShader, entryPoint: 'vs_main' },
      fragment: { module: this.mipShader, entryPoint: 'fs_main', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    this.mipPipelines.set(format, pipeline);
    return pipeline;
  }

  /**
   * Load texture from URL (public method)
   */
  async loadTextureFromURL(textureId: string, url: string): Promise<GPUTexture> {
    try {
      console.log(`[TextureManager] Loading texture from: ${url}`);
      const imageBitmap = await loadImageBitmap(url);
      console.log(
        `[TextureManager] Image loaded, dimensions: ${imageBitmap.width}x${imageBitmap.height}`,
      );

      // Create texture with correct dimensions
      const texture = this.createTexture(persistent(textureId), {
        id: textureId,
        width: imageBitmap.width,
        height: imageBitmap.height,
        format: 'rgba8unorm',
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.RENDER_ATTACHMENT,
        initialData: imageBitmap,
      });

      console.log(`[TextureManager] Texture ${textureId} created with image data`);
      return texture;
    } catch (error) {
      console.error(`[TextureManager] Failed to load texture from ${url}:`, error);
      // Create a fallback 1x1 white texture if loading fails
      return this.createTexture(persistent(textureId), {
        id: textureId,
        width: 1,
        height: 1,
        format: 'rgba8unorm',
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.RENDER_ATTACHMENT,
        initialData: new ImageData(1, 1),
      });
    }
  }

  onDestroy(): void {
    storeOf(this).clear();
  }
}

function mipLevelCountFor(width: number, height: number): number {
  return 1 + Math.floor(Math.log2(Math.max(width, height, 1)));
}

async function loadImageBitmap(url: string): Promise<ImageBitmap> {
  // get image data
  const response = await fetch(url);
  const blob = await response.blob();

  // create ImageBitmap (can be decoded in worker thread); as authored — no premultiplication,
  // no color-space conversion (AssetLoader decodes the same way)
  const imageBitmap = await createImageBitmap(blob, {
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none',
  });

  return imageBitmap;
}

const base64TextureData =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAG0lEQVQIHWPU/8/AxwABjAz/GRgYGBkYGJgBABsDAj8dW2AeAAAAAElFTkSuQmCC';
