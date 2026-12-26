import { WebGPUMaterialDescriptor } from '../../../material/types';
import { GeometryType } from '../../../geometry';
import { mat4 } from 'gl-matrix';
import { BufferType, ResourceType } from './constant';
import { GeometryParams } from './geometry';
import { WebGPUResource } from './resource';

/**
 * pipeline descriptor interface
 */
export interface RenderPipelineDescriptor {
  vertex?: GPUVertexState;
  fragment?: GPUFragmentState;
  primitive?: GPUPrimitiveState;
  depthStencil?: GPUDepthStencilState;
  multisample?: GPUMultisampleState;
  layout?: GPUPipelineLayout;
  label?: string;
}

export interface ComputePipelineDescriptor {
  compute: GPUProgrammableStage;
  layout?: GPUPipelineLayout;
  label?: string;
}

/**
 * bind group layout descriptor interface
 */
export interface BindGroupLayoutDescriptor {
  entries: GPUBindGroupLayoutEntry[];
  label?: string;
}

/**
 * bind group descriptor interface
 */
export interface BindGroupDescriptor {
  layout: GPUBindGroupLayout;
  entries: GPUBindGroupEntry[];
  label?: string;
}

/**
 * buffer descriptor interface
 */
export interface BufferDescriptor {
  type: BufferType;
  size: number;
  usage: GPUBufferUsageFlags;
  dynamic?: boolean;
  mappedAtCreation?: boolean;
}

/**
 * sampler descriptor interface
 */
export interface SamplerDescriptor {
  id: string;
  addressMode: GPUAddressMode;
  magFilter: GPUFilterMode;
  minFilter: GPUFilterMode;
  mipmapFilter?: GPUMipmapFilterMode;
  maxAnisotropy?: number;
}

export interface TextureDescriptor {
  id: string;
  width: number;
  height: number;
  format: GPUTextureFormat;
  usage: GPUTextureUsageFlags;
  initialData?: GPUCopyExternalImageSource;
  // A full mip chain, generated from the uploaded image, unless false: a lookup table (a toon
  // ramp read at an explicit level) has no use for one
  mipmaps?: boolean;
}

export interface PipelineDescriptor {
  id: string;
  shaderId: string;
  vertexBuffers: GPUVertexBufferLayout[];
  primitive: GPUPrimitiveState;
  depthStencil?: GPUDepthStencilState;
  multisample?: GPUMultisampleState;
  targets: GPUColorTargetState[];
  layout: GPUPipelineLayout;
}

export interface InstanceDescriptor {
  id: string;
  modelId: string;
  worldMatrix: mat4;
}

/**
 * Resource descriptor for creation
 */
export interface ResourceDescriptor<T extends WebGPUResource> {
  id: string;
  type: ResourceType;
  factory: () => Promise<T>;
  dependencies?: string[];
  metadata?: Record<string, Any>;
}

/**
 * Geometry instance descriptor for batch creation
 */
export interface GeometryInstanceDescriptor {
  name?: string;
  type: GeometryType;
  params?: GeometryParams<GeometryType>;
  transform: {
    position: [number, number, number];
    rotation: [number, number, number];
    scale: [number, number, number];
    rotationVelocity?: [number, number, number];
  };
  material?: WebGPUMaterialDescriptor;
}
