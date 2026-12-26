import type { CaptureBackground, CaptureQuality, CapturedFrame } from '../../../frame/capture';
import { FrameData } from '../../../frame/types';
import type { GlobalUniforms } from '../../types';

// ===== Core WebGPU Types =====

export interface Scene {
  entities: Set<number>; // Entity IDs
  name: string;
  active: boolean;
}

export interface Mesh {
  id: string;
  vertexBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  indexCount: number;
  topology: GPUPrimitiveTopology;
  vertexCount: number;
  boundingBox?: {
    min: [number, number, number];
    max: [number, number, number];
  };
}

export interface Material {
  id: string;
  shaderId: string;
  albedo: [number, number, number, number];
  metallic: number;
  roughness: number;
  emissive: [number, number, number, number];
  emissiveIntensity: number;
  textures: Map<string, GPUTexture>;
  uniforms: Map<string, GPUBuffer>;
}

export interface Transform {
  position: [number, number, number];
  rotation: [number, number, number]; // Euler angles
  scale: [number, number, number];
  matrix: Float32Array; // 4x4 transformation matrix
}

export interface Texture {
  id: string;
  gpuTexture: GPUTexture;
  format: GPUTextureFormat;
  width: number;
  height: number;
  mipLevelCount: number;
}

export interface Geometry {
  id: string;
  vertices: Float32Array;
  indices?: Uint32Array;
  attributes: Map<string, GPUVertexAttribute>;
  vertexCount: number;
  indexCount?: number;
}

// ===== Descriptor Types =====

export interface MaterialDescriptor {
  id: string;
  shaderId: string;
  albedo?: [number, number, number, number];
  metallic?: number;
  roughness?: number;
  emissive?: [number, number, number, number];
  emissiveIntensity?: number;
  textures?: Map<string, string>; // textureId -> samplerId
  uniforms?: Map<string, ArrayBuffer>;
}

export interface RenderPassDescriptor {
  label?: string;
  colorAttachments: GPURenderPassColorAttachment[];
  depthStencilAttachment?: GPURenderPassDepthStencilAttachment;
  occlusionQuerySet?: GPUQuerySet;
  timestampWrites?: GPURenderPassTimestampWrites;
}

export interface RenderPass {
  encoder: GPURenderPassEncoder;
  end(): void;
}

export interface RenderPipeline {
  pipeline: GPURenderPipeline;
  bindGroupLayouts: GPUBindGroupLayout[];
}

export interface BindGroup {
  bindGroup: GPUBindGroup;
  layout: GPUBindGroupLayout;
}

export interface PostProcessEffect {
  id: string;
  shaderId: string;
  uniforms: Map<string, GPUBuffer>;
  enabled: boolean;
  order: number;
}

export interface ContextConfig {
  width: number;
  height: number;
  dpr: number;
}

// ===== ECS-Oriented Render Interface =====

/**
 * High-level render interface for game logic and ECS systems
 * Provides scene-level operations and resource management
 */
export interface IRenderer {
  // Frame control
  beginFrame(frame: GlobalUniforms): void;
  endFrame(): void;

  onResize(): void;
  destroy(): void;
}

// ===== Low-level WebGPU Backend Interface =====

/**
 * Low-level render backend interface for WebGPU operations
 * Provides direct access to WebGPU primitives and commands
 */
export interface IRenderBackend {
  // Render pass management
  beginRenderPass(descriptor: RenderPassDescriptor): RenderPass;

  // Pipeline and binding management
  setRenderPipeline(pipeline: RenderPipeline): void;
  setBindGroup(index: number, bindGroup: BindGroup): void;

  // Buffer operations
  setVertexBuffer(slot: number, buffer: GPUBuffer, offset?: number, size?: number): void;
  setIndexBuffer(buffer: GPUBuffer, format: GPUIndexFormat, offset?: number, size?: number): void;

  // Synchronization
  submit(): void;

  updateContextConfig(config: ContextConfig): void;
}

// ===== Unified WebGPU Renderer Interface =====

/**
 * Unified WebGPU renderer that combines high-level game logic interface
 * with low-level WebGPU backend operations
 */
export abstract class IWebGPURenderer implements IRenderer, IRenderBackend {
  // ===== Lifecycle =====
  // There is no init step: an implementation is fully built by its own factory before anyone
  // can hold a reference to it (see WebGPURenderer.create).
  abstract destroy(): void;
  abstract onResize(): void;
  /**
   * Render pixels per canvas pixel: the scene and its post chain are drawn at the canvas size
   * times this, and the finished image is resampled to the canvas.
   */
  abstract setRenderScale(scale: number): void;
  /** Releases what the renderer holds for an entity removed from the world. */
  abstract releaseEntity(entityId: number): void;
  abstract updateContextConfig(config: ContextConfig): void;

  // ===== WebGPU Device Access =====
  abstract getDevice(): GPUDevice;
  abstract getContext(): GPUCanvasContext;
  abstract getAdapter(): GPUAdapter;

  // ===== Frame Control =====
  abstract beginFrame(frame: GlobalUniforms): void;
  abstract endFrame(): void;

  // ===== IRenderBackend Implementation =====
  abstract beginRenderPass(descriptor: RenderPassDescriptor): RenderPass;
  abstract setRenderPipeline(pipeline: RenderPipeline): void;
  abstract setBindGroup(index: number, bindGroup: BindGroup): void;
  abstract setVertexBuffer(slot: number, buffer: GPUBuffer, offset?: number, size?: number): void;
  abstract setIndexBuffer(
    buffer: GPUBuffer,
    format: GPUIndexFormat,
    offset?: number,
    size?: number,
  ): void;
  abstract submit(): void;

  // ===== Rendering =====
  /**
   * Draws a frame, resolved once it is submitted. One frame at a time: every pass writes its
   * per-frame state and the shared uniform buffers between its prepare and the submit, so a
   * frame started before the last one submitted would hand it its own matrices. Calling it while
   * `frameInFlight` is an error; a caller with a frame to draw then skips the tick.
   */
  abstract render(deltaTime: number, frameData: FrameData): Promise<void>;

  /** Whether a render() has not yet submitted its frame. */
  abstract readonly frameInFlight: boolean;

  // ===== Capture =====
  /**
   * What the frames are drawn against from the next one on (frame/capture.ts); the viewport
   * shows the picture a capture takes. `null` is the scene as it is, with no capture pass.
   * `quality` selects the passes and whether temporal history has to converge (default `full`).
   */
  abstract setCaptureBackground(
    background: CaptureBackground | null,
    quality?: CaptureQuality,
  ): void;

  /** The next frame's picture as `setCaptureBackground` asked for, resolved once read back. */
  abstract captureFrame(): Promise<CapturedFrame>;

  /**
   * Builds every GPU resource drawing `frameData` needs — geometry, material bindings and the
   * pipelines of every pass, compiled off the frame — without drawing anything, so the frame
   * that first draws it does not stall on them. The renderables need not be on screen.
   */
  abstract preload(frameData: FrameData): Promise<void>;

  // ===== Performance Monitoring =====
  abstract getRenderStats(): {
    frameTime: number;
    drawCalls: number;
    triangles: number;
    memoryUsage: {
      buffers: number;
      textures: number;
      total: number;
    };
  };
}
