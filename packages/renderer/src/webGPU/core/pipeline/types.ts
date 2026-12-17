import { GeometryData, VertexFormat } from '@renderer/geometry/GeometryFactory';
import {
  AlphaMode,
  FaceCulling,
  MaterialPipelineFacts,
  materialFaceCulling,
  TransparentBlendMode,
} from '../../../material/types';
import type { MaterialFamily } from '../materialFamily';
import { mat4, vec3 } from 'gl-matrix';
import { GeometryCacheItem } from '../types';

export interface GeometryInstance {
  geometry: GeometryCacheItem;
  transform: mat4;
  scale: vec3;
  position: vec3;
  rotation: vec3;
  mvpBuffer: GPUBuffer;
  mvpBindGroup: GPUBindGroup;
}

/**
 * Render purpose - determines the main rendering goal and pipeline configuration
 */
export type RenderPurpose =
  | 'opaque'
  | 'transparent'
  | 'wireframe'
  | 'shadow'
  | 'ui'
  | 'postprocess';

/**
 * Bind Group Layout Order - defines the fixed order of bind groups in pipeline layout
 * This ensures consistent resource indexing across all shaders
 */
export enum BindGroupLayoutOrder {
  TIME = 0, // Group 0: Time uniforms (per-frame changes)
  MVP = 1, // Group 1: MVP matrices (camera changes)
  TEXTURE = 2, // Group 2: Texture resources (material type changes)
  MATERIAL = 3, // Group 3: Material uniforms (per-object changes)
  LIGHTING = 4, // Group 4: Lighting uniforms (optional)
  CUSTOM = 6, // Group 6+: Custom bind groups (optional)
}

export enum BindGroupLayoutName {
  TIME = 'timeBindGroupLayout',
  MVP = 'mvpBindGroupLayout',
  TEXTURE = 'textureBindGroupLayout',
  MATERIAL = 'materialBindGroupLayout',
  LIGHTING = 'lightingBindGroupLayout',
}

/**
 * Bind Group Layout Configuration
 */
export interface BindGroupLayoutConfig {
  order: BindGroupLayoutOrder;
  name: string;
  description: string;
  isRequired: boolean;
  visibility: GPUShaderStageFlags;
  entries: GPUBindGroupLayoutEntry[];
}

/**
 * Semantic Pipeline Key - ECS system level
 * High-level semantic characteristics that affect rendering strategy
 */
export interface SemanticPipelineKey {
  // Render pass type (affects overall rendering strategy)
  renderPass: 'opaque' | 'transparent' | 'wireframe' | 'shadow';

  // Material characteristics (business layer concerns)
  alphaMode: AlphaMode;
  cullMode: FaceCulling;
  // Depth write of the draw. Opaque materials write; blend materials that still write depth
  // carry the material's own ZWrite state (_ZWrite). A material family may decide otherwise
  // (MaterialFamily.pipelineFacts).
  depthWrite: boolean;
  // Depth test of the draw. A blend material's is its own ZTest state (_ZTest, a Unity
  // CompareFunction); opaque materials keep 'less'. A material family may decide otherwise
  // (MaterialFamily.pipelineFacts).
  depthCompare: GPUCompareFunction;
  // How a blend material combines with the framebuffer (material/types.ts): straight alpha,
  // premultiplied (HGRP's effect shaders ask for One/OneMinusSrcAlpha — rendered as straight
  // they darken by a second factor of alpha) or multiply (the overlay-shadow shells). Only
  // meaningful when alphaMode is 'blend'.
  blendMode: TransparentBlendMode;
  // The stencil role of the draw, named by its material family ('none' for every other
  // material); the family turns it into stencil state (MaterialFamily.stencilState). Expressed
  // here because it is pipeline state; the reference value is pass state the encoder sets per
  // draw.
  stencil: string;

  // Vertex format (affects shader compilation)
  vertexFormat: VertexFormat; // simple=position, full=position+normal+uv, colored=position+color

  // Texture usage (affects shader variants)
  hasTextures: boolean;

  // Geometry type
  primitiveType: 'triangle' | 'line';

  // Custom shader support
  customShaderId?: string; // ID of custom shader to use

  // Vertex attributes (bit flags for actual vertex data)
  vertexAttributes?: number; // Optional for backward compatibility
}

/**
 * GPU Pipeline Key - WebGPU renderer internal
 * Direct mapping to WebGPU states and shader compilation parameters
 */
export type GpuBlendState =
  | 'replace'
  | 'alpha-blend'
  | 'alpha-blend-premultiplied'
  | 'multiply'
  | 'additive'
  | 'additive-alpha';

export interface GpuPipelineKey {
  // Direct WebGPU state mapping
  blendState: GpuBlendState;
  cullMode: 'none' | 'front' | 'back';
  topology: 'triangle-list' | 'line-list';
  depthWrite: boolean;
  depthTest: boolean;
  depthCompare: GPUCompareFunction;
  stencil: string;

  // Shader compilation parameters
  vertexAttributes: number; // Bitmask: POSITION|NORMAL|UV|COLOR
  shaderDefines: string[]; // ['HAS_TEXTURES', 'USE_VERTEX_COLORS']
  customShaderId?: string; // Custom shader ID for specialized rendering
}

/**
 * Pipeline descriptor for creating WebGPU render pipelines
 */
export interface PipelineDescriptor {
  shaderModule: {
    vertex: GPUShaderModule;
    fragment: GPUShaderModule;
  };
  vertexState: {
    entryPoint: string;
    buffers: GPUVertexBufferLayout[];
    constants?: Record<string, number>;
  };
  fragmentState: {
    entryPoint: string;
    targets: GPUColorTargetState[];
    constants?: Record<string, number>;
  };
  primitiveState: {
    topology: GPUPrimitiveTopology;
    stripIndexFormat?: GPUIndexFormat;
    frontFace?: GPUFrontFace;
    cullMode?: GPUCullMode;
  };
  depthStencilState?: GPUDepthStencilState;
  multisampleState?: GPUMultisampleState;
  layout: GPUPipelineLayout;
  label?: string;
}

/**
 * Pipeline cache entry
 */
export interface PipelineCacheEntry {
  pipeline: GPURenderPipeline;
  descriptor: PipelineDescriptor;
  lastUsed: number;
  useCount: number;
}

/**
 * Pipeline creation options
 */
export interface PipelineCreationOptions {
  // Shader configuration
  vertexShaderPath?: string;
  fragmentShaderPath?: string;
  shaderDefines?: Record<string, string | number | boolean>;

  // Vertex format configuration
  vertexFormat: 'simple' | 'full';

  // Render state overrides
  depthTest?: boolean;
  depthWrite?: boolean;
  depthCompare?: GPUCompareFunction;
  cullMode?: GPUCullMode;
  frontFace?: GPUFrontFace;

  // Blend state
  blendEnabled?: boolean;
  blendColor?: GPUBlendComponent;
  blendAlpha?: GPUBlendComponent;

  // Custom pipeline layout
  customLayout?: GPUPipelineLayout;

  // Bind group layouts (for automatic layout generation)
  bindGroupLayouts?: GPUBindGroupLayout[];
}

export function materialFloat(material: MaterialPipelineFacts, key: string): number | undefined {
  return 'floats' in material
    ? (material as { floats: Record<string, number> }).floats[key]
    : undefined;
}

// Unity's CompareFunction enum, the value space of a material's _ZTest. 'less' stands in for
// Disabled and for a material that carries no _ZTest (a non-Unity blend material).
const UNITY_COMPARE_FUNCTION: Record<number, GPUCompareFunction> = {
  1: 'never',
  2: 'less',
  3: 'equal',
  4: 'less-equal',
  5: 'greater',
  6: 'not-equal',
  7: 'greater-equal',
  8: 'always',
};

export function unityCompareFunction(value: number | undefined): GPUCompareFunction {
  return (value !== undefined && UNITY_COMPARE_FUNCTION[value]) || 'less';
}

/**
 * Generate semantic pipeline key from material and geometry data
 * High-level semantic characteristics for ECS system
 */
export function generateSemanticPipelineKey(
  material: MaterialPipelineFacts,
  geometry: GeometryData,
  options: Partial<PipelineCreationOptions> = {},
  family?: MaterialFamily,
): SemanticPipelineKey {
  const facts = family?.pipelineFacts(material) ?? defaultPipelineFacts(material);
  return {
    renderPass: determineRenderPass(material, options),
    alphaMode: material.alphaMode || 'opaque',
    cullMode: materialFaceCulling(material),
    depthWrite: facts.depthWrite,
    depthCompare: facts.depthCompare,
    blendMode: material.alphaMode === 'blend' ? (material.blendMode ?? 'straight') : 'straight',
    stencil: facts.stencil,
    hasTextures: hasAnyTexture(material),
    primitiveType: determinePrimitiveType(geometry, options),
    vertexFormat: geometry.vertexFormat,
    customShaderId: facts.shaderId ?? material.customShaderId,
    // Use actual vertex attributes from geometry data if available
    vertexAttributes: geometry.vertexAttributes,
  };
}

/**
 * Generate semantic cache key from semantic pipeline key
 */
export function generateSemanticCacheKey(key: SemanticPipelineKey): string {
  const keys = [
    key.renderPass,
    key.alphaMode,
    key.cullMode,
    key.depthWrite,
    key.depthCompare,
    key.blendMode,
    key.stencil,
    key.vertexFormat,
    key.hasTextures,
    key.primitiveType,
    key.customShaderId,
  ];
  return keys.join('_');
}

/**
 * Generate GPU cache key from GPU pipeline key
 */
export function generateGpuCacheKey(key: GpuPipelineKey): string {
  const defines = key.shaderDefines.sort().join(',');
  const keys = [
    key.blendState,
    key.cullMode,
    key.topology,
    key.depthWrite,
    key.depthTest,
    key.depthCompare,
    key.stencil,
    key.vertexAttributes,
    defines,
    key.customShaderId || 'default',
  ];
  return keys.join('_');
}

/**
 * Convert semantic pipeline key to GPU pipeline key
 */
export function convertToGpuPipelineKey(semanticKey: SemanticPipelineKey): GpuPipelineKey {
  return {
    blendState: determineBlendState(semanticKey),
    cullMode: determineCullMode(semanticKey),
    topology: determineTopology(semanticKey),
    depthWrite: semanticKey.depthWrite,
    depthTest: determineDepthTest(semanticKey),
    depthCompare: semanticKey.depthCompare,
    stencil: semanticKey.stencil,
    vertexAttributes: semanticKey.vertexAttributes ?? determineVertexAttributes(semanticKey),
    shaderDefines: generateShaderDefines(semanticKey),
    customShaderId: semanticKey.customShaderId,
  };
}

/**
 * Check if material has any textures
 */
function hasAnyTexture(material: MaterialPipelineFacts): boolean {
  return !!(
    material.albedoTexture ||
    material.normalTexture ||
    material.metallicRoughnessTexture ||
    material.emissiveTexture
  );
}

/**
 * Determine render purpose from material properties
 */
export function determineRenderPurpose(material: MaterialPipelineFacts): RenderPurpose {
  if (material.alphaMode === 'blend') {
    return 'transparent';
  } else if (material.alphaMode === 'mask') {
    return 'opaque'; // Alpha mask is handled in shader
  } else {
    return 'opaque';
  }
}

/**
 * Determine render pass from material and options
 */
function determineRenderPass(
  material: MaterialPipelineFacts,
  options: Partial<PipelineCreationOptions> = {},
): 'opaque' | 'transparent' | 'wireframe' | 'shadow' {
  // Check for wireframe mode
  if (options.shaderDefines?.WIREFRAME_MODE) {
    return 'wireframe';
  }

  // Check for shadow mode
  if (options.shaderDefines?.SHADOW_MAP_MODE) {
    return 'shadow';
  }

  // Check alpha mode
  if (material.alphaMode === 'blend') {
    return 'transparent';
  }

  return 'opaque';
}

/**
 * Determine primitive type from geometry and options
 */
function determinePrimitiveType(
  geometry: GeometryData,
  options: Partial<PipelineCreationOptions> = {},
): 'triangle' | 'line' {
  // Check if wireframe mode is requested
  if (options.shaderDefines?.WIREFRAME_MODE) {
    return 'line';
  }

  // Use primitive type from geometry data
  if (geometry.primitiveType === 'line-list' || geometry.primitiveType === 'line-strip') {
    return 'line';
  }

  // Default to triangle for most geometry
  return 'triangle';
}

/**
 * Determine blend state from semantic key
 */
function determineBlendState(semanticKey: SemanticPipelineKey): GpuBlendState {
  if (semanticKey.alphaMode === 'blend') {
    switch (semanticKey.blendMode) {
      case 'premultiplied':
        return 'alpha-blend-premultiplied';
      case 'multiply':
        return 'multiply';
      case 'additive':
        return 'additive';
      case 'additiveAlpha':
        return 'additive-alpha';
      default:
        return 'alpha-blend';
    }
  }
  // A cutout writes what survives its clip as an opaque surface: its alpha is the clip's input,
  // not an opacity (Blend One Zero)
  return 'replace';
}

/**
 * Determine cull mode from semantic key
 */
function determineCullMode(semanticKey: SemanticPipelineKey): 'none' | 'front' | 'back' {
  if (semanticKey.renderPass === 'wireframe' || semanticKey.vertexFormat === 'pmx') {
    return 'none';
  }

  return semanticKey.cullMode;
}

/**
 * Determine topology from semantic key
 */
function determineTopology(semanticKey: SemanticPipelineKey): 'triangle-list' | 'line-list' {
  return semanticKey.primitiveType === 'line' ? 'line-list' : 'triangle-list';
}

/** The depth and stencil state of a material's draw: the pipeline facts a family may decide. */
export interface MaterialDepthFacts {
  depthWrite: boolean;
  depthCompare: GPUCompareFunction;
  stencil: string;
  /** The shader the main draw goes through, when the family swaps the material's own. */
  shaderId?: string;
}

function defaultPipelineFacts(material: MaterialPipelineFacts): MaterialDepthFacts {
  const blend = material.alphaMode === 'blend';
  return {
    depthWrite: blend ? materialFloat(material, '_ZWrite') === 1 : true,
    depthCompare: blend ? unityCompareFunction(materialFloat(material, '_ZTest')) : 'less',
    stencil: 'none',
  };
}

/**
 * Determine depth test from semantic key
 */
function determineDepthTest(semanticKey: SemanticPipelineKey): boolean {
  return semanticKey.renderPass !== 'wireframe';
}

/**
 * Determine vertex attributes from semantic key
 */
function determineVertexAttributes(semanticKey: SemanticPipelineKey): number {
  let attributes = 0x01; // POSITION

  // Use switch-case to determine vertex attributes based on vertex format
  switch (semanticKey.vertexFormat) {
    case 'full':
      attributes |= 0x02; // NORMAL
      attributes |= 0x04; // UV
      break;
    case 'colored':
      attributes |= 0x08; // COLOR
      break;
    case 'pmx':
      // PMX format: position + normal + uv + skinIndices + skinWeights
      attributes |= 0x02; // NORMAL
      attributes |= 0x04; // UV
      attributes |= 0x10; // SKINNING (skinIndices + skinWeights)
      attributes |= 0x20; // EDGE_RATIO
      break;
    case 'gltf':
      // GLTF format: position + optional attributes based on actual data
      // For GLTF, we need to use the actual vertex attributes from the geometry data
      // This will be handled by the pipeline creation logic that has access to the geometry data
      // For now, set a minimal set that most GLTF models have
      attributes |= 0x02; // NORMAL (most GLTF models have normals)
      attributes |= 0x04; // UV0 (most GLTF models have UV coordinates)
      break;
    // No additional attributes for 'simple' or unknown formats
  }

  return attributes;
}

/**
 * Generate shader defines from semantic key
 */
function generateShaderDefines(semanticKey: SemanticPipelineKey): string[] {
  const defines: string[] = [];

  // Alpha mode defines
  defines.push(`ALPHA_MODE_${semanticKey.alphaMode.toUpperCase()}`);

  // Texture defines
  if (semanticKey.hasTextures) {
    defines.push('HAS_TEXTURES');
  }

  // Primitive type defines
  defines.push(`PRIMITIVE_TYPE_${semanticKey.primitiveType.toUpperCase()}`);

  // Double-sided define
  if (semanticKey.cullMode === 'none') {
    defines.push('DOUBLE_SIDED');
  }

  // Render pass defines
  defines.push(`RENDER_PASS_${semanticKey.renderPass.toUpperCase()}`);

  return defines;
}

/**
 * How a missing pipeline is built: 'sync' (createRenderPipeline) for a frame that draws with
 * it now, 'async' (createRenderPipelineAsync) for a preload, whose compile must not stall the
 * frames presenting meanwhile.
 */
export type PipelineCompile = 'sync' | 'async';
