import { createHash } from 'node:crypto';

/**
 * A WebGPU implementation that builds nothing and records everything: every object a device
 * creates is a plain record of its descriptor, so a pipeline can be written out as the state it
 * was asked for (blend, depth, stencil, layouts, the shader source's hash) and two builds of the
 * renderer compared byte for byte, in node, with no GPU.
 *
 * Command encoders record the calls made on them; `commands` serializes them with every GPU
 * object replaced by its descriptor's identity, so the encode order of a frame can be compared
 * the same way.
 */

interface GPURecord {
  readonly kind: string;
  readonly descriptor: Record<string, unknown>;
}

const records = new WeakMap<object, GPURecord>();

function create(kind: string, descriptor: object, extra: Record<string, unknown> = {}): object {
  const object = { label: (descriptor as { label?: string }).label ?? '', ...extra };
  records.set(object, { kind, descriptor: descriptor as Record<string, unknown> });
  return object;
}

const sha = (text: string) => createHash('sha1').update(text).digest('hex').slice(0, 16);

/**
 * The value with every GPU object replaced by what identifies it: a shader module by the hash of
 * its source, a layout by its entries, a resource (buffer, texture, view, sampler, bind group) by
 * its kind and label.
 */
export function describe(value: unknown, seen = new Set<object>()): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (ArrayBuffer.isView(value))
    return `${value.constructor.name}(${(value as Uint8Array).length})`;
  if (Array.isArray(value)) return value.map((v) => describe(v, seen));
  const record = records.get(value);
  if (record) {
    switch (record.kind) {
      case 'shaderModule':
        return { wgsl: sha(String(record.descriptor.code)) };
      case 'bindGroupLayout':
        return { entries: describe(record.descriptor.entries, seen) };
      case 'pipelineLayout':
        return { bindGroupLayouts: describe(record.descriptor.bindGroupLayouts, seen) };
      case 'autoLayout':
        return 'auto';
      default:
        return `${record.kind}:${String(record.descriptor.label ?? '')}`;
    }
  }
  if (seen.has(value)) return '[cycle]';
  seen.add(value);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    out[key] = describe((value as Record<string, unknown>)[key], seen);
  }
  seen.delete(value);
  return out;
}

/** A pass or command encoder: every call is recorded, none has an effect. */
function recordingEncoder(log: unknown[][], kind: string): object {
  const encoder: Record<string, unknown> = {};
  return new Proxy(encoder, {
    get(_, name: string) {
      if (name === 'label') return kind;
      if (name === 'then') return undefined;
      return (...args: unknown[]) => {
        log.push([`${kind}.${name}`, ...args.map((a) => describe(a))]);
        if (name === 'beginRenderPass') return recordingEncoder(log, 'render');
        if (name === 'beginComputePass') return recordingEncoder(log, 'compute');
        if (name === 'finish') return create('commandBuffer', {});
        return undefined;
      };
    },
  });
}

export interface RecordingGPU {
  readonly device: GPUDevice;
  /** Every render and compute pipeline the device was asked for, described. */
  pipelines(): unknown[];
  /** The calls recorded on command encoders since the last `takeCommands`. */
  takeCommands(): unknown[][];
  /** The source of every shader module, by the hash a described module carries. */
  shaderSources(): ReadonlyMap<string, string>;
}

function texture(descriptor: GPUTextureDescriptor): object {
  const size = descriptor.size as number[] | GPUExtent3DDict;
  const [width, height, depth] = Array.isArray(size)
    ? [size[0], size[1] ?? 1, size[2] ?? 1]
    : [
        (size as GPUExtent3DDict).width,
        (size as GPUExtent3DDict).height ?? 1,
        (size as GPUExtent3DDict).depthOrArrayLayers ?? 1,
      ];
  const object = create('texture', descriptor, {
    width,
    height,
    depthOrArrayLayers: depth,
    format: descriptor.format,
    usage: descriptor.usage,
    mipLevelCount: descriptor.mipLevelCount ?? 1,
    sampleCount: descriptor.sampleCount ?? 1,
    dimension: descriptor.dimension ?? '2d',
    destroy() {},
  }) as Record<string, unknown>;
  object.createView = (view: GPUTextureViewDescriptor = {}) =>
    create('textureView', {
      label: `${descriptor.label ?? ''}${view.label ? `/${view.label}` : ''}`,
    });
  return object;
}

export function createRecordingGPU(): RecordingGPU {
  const pipelines: object[] = [];
  const log: unknown[][] = [];
  const sources = new Map<string, string>();

  const features = new Set<string>(['timestamp-query', 'texture-compression-bc']);
  const limits: Record<string, number> = {
    maxTextureDimension2D: 16384,
    maxBindGroups: 4,
    maxSampledTexturesPerShaderStage: 48,
    maxSamplersPerShaderStage: 16,
    maxStorageBuffersPerShaderStage: 10,
    maxUniformBuffersPerShaderStage: 12,
    maxStorageBufferBindingSize: 1 << 30,
    maxUniformBufferBindingSize: 65536,
    maxBufferSize: 1 << 30,
    maxComputeWorkgroupStorageSize: 32768,
    maxColorAttachments: 8,
    maxVertexBuffers: 8,
    maxVertexAttributes: 16,
    minUniformBufferOffsetAlignment: 256,
    minStorageBufferOffsetAlignment: 256,
  };

  const renderPipeline = (descriptor: GPURenderPipelineDescriptor) => {
    const pipeline = create('renderPipeline', descriptor, {
      getBindGroupLayout: (i: number) => create('autoLayout', { label: `auto${i}` }),
    });
    pipelines.push(pipeline);
    return pipeline;
  };
  const computePipeline = (descriptor: GPUComputePipelineDescriptor) => {
    const pipeline = create('computePipeline', descriptor, {
      getBindGroupLayout: (i: number) => create('autoLayout', { label: `auto${i}` }),
    });
    pipelines.push(pipeline);
    return pipeline;
  };

  const device = {
    label: 'recording',
    features,
    limits,
    lost: new Promise(() => {}),
    onuncapturederror: null,
    queue: {
      label: 'queue',
      writeBuffer() {},
      writeTexture() {},
      copyExternalImageToTexture() {},
      submit() {},
      onSubmittedWorkDone: async () => {},
    },
    createBuffer: (descriptor: GPUBufferDescriptor) =>
      create('buffer', descriptor, {
        size: descriptor.size,
        usage: descriptor.usage,
        mapState: 'unmapped',
        getMappedRange: () => new ArrayBuffer(descriptor.size),
        mapAsync: async () => {},
        unmap() {},
        destroy() {},
      }),
    createTexture: texture,
    createSampler: (descriptor: GPUSamplerDescriptor = {}) => create('sampler', descriptor),
    createBindGroupLayout: (descriptor: GPUBindGroupLayoutDescriptor) =>
      create('bindGroupLayout', descriptor),
    createPipelineLayout: (descriptor: GPUPipelineLayoutDescriptor) =>
      create('pipelineLayout', descriptor),
    createBindGroup: (descriptor: GPUBindGroupDescriptor) => create('bindGroup', descriptor),
    createShaderModule: (descriptor: GPUShaderModuleDescriptor) => {
      sources.set(sha(descriptor.code), descriptor.code);
      return create('shaderModule', descriptor, {
        getCompilationInfo: async () => ({ messages: [] }),
      });
    },
    createRenderPipeline: renderPipeline,
    createRenderPipelineAsync: async (descriptor: GPURenderPipelineDescriptor) =>
      renderPipeline(descriptor),
    createComputePipeline: computePipeline,
    createComputePipelineAsync: async (descriptor: GPUComputePipelineDescriptor) =>
      computePipeline(descriptor),
    createQuerySet: (descriptor: GPUQuerySetDescriptor) => create('querySet', descriptor),
    createCommandEncoder: () => recordingEncoder(log, 'encoder'),
    pushErrorScope() {},
    popErrorScope: async () => null,
    addEventListener() {},
    destroy() {},
  };

  return {
    device: device as unknown as GPUDevice,
    pipelines: () =>
      pipelines.map((pipeline) => {
        const { kind, descriptor } = records.get(pipeline)!;
        return { kind, ...(describe(descriptor) as object) };
      }),
    takeCommands: () => log.splice(0),
    shaderSources: () => sources,
  };
}

/** The browser globals the renderer reads: `navigator.gpu`, the usage flags, a canvas. */
export function installRecordingGPU(gpu: RecordingGPU): HTMLCanvasElement {
  const flags = (names: string[]) => Object.fromEntries(names.map((name, i) => [name, 1 << i]));
  Object.assign(globalThis, {
    GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
    GPUBufferUsage: flags([
      'MAP_READ',
      'MAP_WRITE',
      'COPY_SRC',
      'COPY_DST',
      'INDEX',
      'VERTEX',
      'UNIFORM',
      'STORAGE',
      'INDIRECT',
      'QUERY_RESOLVE',
    ]),
    GPUTextureUsage: flags([
      'COPY_SRC',
      'COPY_DST',
      'TEXTURE_BINDING',
      'STORAGE_BINDING',
      'RENDER_ATTACHMENT',
    ]),
    GPUColorWrite: { RED: 1, GREEN: 2, BLUE: 4, ALPHA: 8, ALL: 15 },
    GPUMapMode: { READ: 1, WRITE: 2 },
    ImageData: class ImageData {},
    window: globalThis,
    devicePixelRatio: 1,
  });
  const adapter = {
    features: gpu.device.features,
    limits: gpu.device.limits,
    info: { vendor: 'recording', architecture: '' },
    requestDevice: async () => gpu.device,
  };
  Object.defineProperty(globalThis.navigator, 'gpu', {
    configurable: true,
    value: {
      requestAdapter: async () => adapter,
      getPreferredCanvasFormat: () => 'bgra8unorm',
    },
  });
  const canvas = {
    width: 1280,
    height: 720,
    clientWidth: 1280,
    clientHeight: 720,
    style: {},
    getContext: () => ({
      canvas,
      configure() {},
      unconfigure() {},
      getCurrentTexture: () =>
        texture({
          label: 'swapchain',
          size: [canvas.width, canvas.height],
          format: 'bgra8unorm',
          usage: 0,
        }),
    }),
    addEventListener() {},
  };
  return canvas as unknown as HTMLCanvasElement;
}
