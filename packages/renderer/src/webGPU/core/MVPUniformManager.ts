import { FrameData, RenderData, RenderEnvironmentEffect } from '../../frame/types';
import { mat4 } from 'gl-matrix';
import { BindGroupManager } from './BindGroupManager';
import { BufferManager } from './BufferManager';
import { ServiceTokens } from './decorators/DIContainer';
import { Inject, Injectable } from './decorators/inject';
import { persistent, type OwnedKey, scoped } from './resourceGraph';
import { type DrawOwner, instanceKey } from './drawOwnership';
import { BufferType } from './types';
import { GeometryCacheItem } from './types/geometry';

const IDENTITY = mat4.create();

/**
 * MVP Uniform Manager
 *
 * Responsibilities:
 * - Manage MVP (Model-View-Projection) uniform buffers and bind groups
 * - Calculate MVP matrices and camera data for rendering
 * - Provide efficient buffer reuse and management
 * - Handle per-object MVP uniform updates
 */
@Injectable(ServiceTokens.MVP_UNIFORM_MANAGER)
export class MVPUniformManager {
  @Inject(ServiceTokens.WEBGPU_DEVICE)
  private accessor device!: GPUDevice;

  @Inject(ServiceTokens.BUFFER_MANAGER)
  private accessor bufferManager!: BufferManager;

  @Inject(ServiceTokens.BIND_GROUP_MANAGER)
  private accessor bindGroupManager!: BindGroupManager;

  // Every per-draw resource here is created under the draw's identity key (resourceGraph.ts)
  // and found again through the buffer / bind group managers' caches:
  // - the MVP buffer and its bind group under RenderData.uniformKey (one per draw instance —
  //   never share a buffer across draws with different matrices: every queue.writeBuffer
  //   lands before the frame's submit, so sharing is last-write-wins);
  // - the joint palette under RenderData.skinKey (one skeleton, many draws);
  // - the morph weights under uniformKey (glTF weights belong to the mesh instance, which
  //   every primitive of it shares). The deltas themselves are per geometry
  //   (GeometryCacheItem.morphBuffer).
  // MVP data, palettes and weights upload at most once per frame, so a character's primitives
  // and every pass drawing them share a single writeBuffer: these are the keys uploaded in
  // `uploadFrame`.
  private uploadFrame = -1;
  private readonly uploaded = new Set<string>();
  private identityJointBuffer?: GPUBuffer;
  private noMorphTargetsBuffer?: GPUBuffer;
  private noMorphWeightsBuffer?: GPUBuffer;

  // Sub-pixel projection offset in NDC units for the frame being encoded (TAA jitter). Applied
  // to every draw's projection here, so the prepass, the forward pass and the HGRP stages
  // all see the same jittered camera; the camera data itself stays unjittered for the TAA
  // reprojection.
  private projectionJitter: [number, number] = [0, 0];

  private worldSpaceBuffer?: GPUBuffer;
  private worldSpaceUploadFrame?: number;
  private readonly jitteredProjection = mat4.create();

  // Constants for uniform buffer layout
  private readonly MVP_BUFFER_SIZE = 416; // 104 floats × 4 bytes
  private readonly uniformData = new Float32Array(this.MVP_BUFFER_SIZE / 4);
  private readonly scratchMVP = mat4.create();
  private readonly FLOATS_PER_MATRIX = 16;
  private readonly FLOATS_PER_VECTOR = 4;

  /**
   * Initialize the MVP uniform manager
   */
  async initialize(): Promise<void> {
    this.initializeBindGroupLayout();
  }

  /**
   * Initialize the MVP bind group layout
   */
  private initializeBindGroupLayout(): void {
    this.bindGroupManager.createBindGroupLayout(persistent('mvpBindGroupLayout'), {
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        // Skeletal joint palette. It shares group 1 with the model matrix because both are
        // this draw's vertex transform, and because WebGPU caps maxBindGroups at 4 — the
        // HGRP pipelines already use time/mvp/material/frame. Shaders that do no skinning
        // simply do not declare it (a layout may carry more entries than a shader uses).
        // Fragment-visible as well: the HGRP face shader reads the head joint's entry to
        // build its object frame (hgrp_object_to_world).
        {
          binding: 1,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'read-only-storage' },
        },
        // Morph targets of the drawn geometry and the instance's weights
        // (core/gltf_morphing.wgsl). Like the palette, every draw binds them: a geometry
        // without targets gets a header saying zero targets, and the shader's loop never runs.
        {
          binding: 2,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: 'read-only-storage' },
        },
        {
          binding: 3,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: 'read-only-storage' },
        },
      ],
      label: 'MVP Bind Group Layout',
    });
  }

  /**
   * The palette bound by every draw that is not skinned: a single identity matrix, so the
   * default vertex attributes (joint 0, weight 1) skin to a no-op.
   */
  private getIdentityJointBuffer(): GPUBuffer {
    if (!this.identityJointBuffer) {
      this.identityJointBuffer = this.bufferManager.createCustomBuffer(
        persistent('Joint_Palette_Identity'),
        {
          type: BufferType.STORAGE,
          size: 64,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        },
      );
      this.device.queue.writeBuffer(this.identityJointBuffer, 0, new Float32Array(mat4.create()));
    }
    return this.identityJointBuffer;
  }

  // A GLTFMorphTargets header with target_count 0 plus the one array element the binding's
  // minimum size asks for
  private getNoMorphTargetsBuffer(): GPUBuffer {
    if (!this.noMorphTargetsBuffer) {
      this.noMorphTargetsBuffer = this.bufferManager.createCustomBuffer(
        persistent('Morph_Targets_None'),
        {
          type: BufferType.STORAGE,
          size: 32,
          usage: GPUBufferUsage.STORAGE,
        },
      );
    }
    return this.noMorphTargetsBuffer;
  }

  private getNoMorphWeightsBuffer(): GPUBuffer {
    if (!this.noMorphWeightsBuffer) {
      this.noMorphWeightsBuffer = this.bufferManager.createCustomBuffer(
        persistent('Morph_Weights_None'),
        {
          type: BufferType.STORAGE,
          size: 16,
          usage: GPUBufferUsage.STORAGE,
        },
      );
    }
    return this.noMorphWeightsBuffer;
  }

  /**
   * Get or create the joint palette buffer for a skin instance. Sized from the first upload:
   * a skeleton's joint count is fixed by its asset, so growth would mean a different skin.
   */
  private getOrCreateJointBuffer(skinKey: OwnedKey, byteLength: number): GPUBuffer {
    return this.bufferManager.createCustomBuffer(scoped(skinKey, 'palette'), {
      type: BufferType.STORAGE,
      size: byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
  }

  /**
   * Get or create MVP buffer for a draw instance
   */
  private getOrCreateMVPBuffer(uniformKey: OwnedKey): GPUBuffer {
    return this.bufferManager.createCustomBuffer(scoped(uniformKey, 'mvp'), {
      type: BufferType.UNIFORM,
      size: Number(this.MVP_BUFFER_SIZE),
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }

  // Whether `key` is not uploaded yet in this frame; marks it uploaded
  private firstUpload(key: string, frameData: Pick<FrameData, 'globalUniforms'>): boolean {
    const frame = frameData.globalUniforms.frameCount;
    if (frame !== this.uploadFrame) {
      this.uploadFrame = frame;
      this.uploaded.clear();
    }
    if (this.uploaded.has(key)) return false;
    this.uploaded.add(key);
    return true;
  }

  /**
   * Get or create MVP bind group for a draw instance. The cache key pairs the draw instance
   * with its skin and, for a morphed primitive, its geometry: the same transform slot bound to
   * a different palette or different morph targets is a different group.
   */
  private getOrCreateMVPBindGroup(
    renderable: RenderData,
    geometry: GeometryCacheItem,
    jointBuffer: GPUBuffer,
    morphWeightBuffer: GPUBuffer,
  ): GPUBindGroup {
    const uniformKey = instanceKey(renderable, renderable.uniformKey);
    const cacheKey = `${mvpBindingKey(renderable, geometry)}|${renderable.skinKey ?? ''}`;
    const id = scoped(uniformKey, `bind:${cacheKey}`);
    return this.bindGroupManager.ensureBindGroup(id, () => {
      const mvpBuffer = this.getOrCreateMVPBuffer(uniformKey);
      const mvpBindGroupLayout = this.bindGroupManager.getBindGroupLayout('mvpBindGroupLayout');
      if (!mvpBindGroupLayout) {
        throw new Error('MVP bind group layout not found');
      }
      return {
        layout: mvpBindGroupLayout,
        entries: [
          {
            binding: 0,
            resource: { buffer: mvpBuffer },
          },
          {
            binding: 1,
            resource: { buffer: jointBuffer },
          },
          {
            binding: 2,
            resource: { buffer: geometry.morphBuffer ?? this.getNoMorphTargetsBuffer() },
          },
          {
            binding: 3,
            resource: { buffer: morphWeightBuffer },
          },
        ],
        label: id.id,
      };
    });
  }

  setProjectionJitter(ndcX: number, ndcY: number): void {
    this.projectionJitter[0] = ndcX;
    this.projectionJitter[1] = ndcY;
  }

  // The camera projection with the frame's jitter folded in. Column-major: elements 8 and 9
  // multiply view z into clip x/y, and clip w is -z, so adding d there shifts NDC by -d.
  private projectionFor(camera: FrameData['scene']['camera']): Float32Array {
    const [jx, jy] = this.projectionJitter;
    if (jx === 0 && jy === 0) {
      return camera.projectionMatrix;
    }
    mat4.copy(this.jitteredProjection, camera.projectionMatrix);
    this.jitteredProjection[8] -= jx;
    this.jitteredProjection[9] -= jy;
    return this.jitteredProjection as unknown as Float32Array;
  }

  /**
   * The bind group of a renderable's MVP data, uploaded at most once per frame: every pass and
   * stage that draws the instance shades it with the frame's one camera, so the first one to
   * bind it uploads what all of them read. A pass binds it again only when mvpBindingKey
   * changes.
   */
  updateMVPUniforms(
    renderable: RenderData,
    geometry: GeometryCacheItem,
    frameData: FrameData,
  ): GPUBindGroup {
    const uniformKey = instanceKey(renderable, renderable.uniformKey);
    const mvpBuffer = this.getOrCreateMVPBuffer(uniformKey);
    const jointBuffer = this.updateJointPalette(renderable, frameData);
    const morphWeightBuffer = this.updateMorphWeights(renderable, geometry, frameData);
    const mvpBindGroup = this.getOrCreateMVPBindGroup(
      renderable,
      geometry,
      jointBuffer,
      morphWeightBuffer,
    );

    if (this.firstUpload(`mvp:${uniformKey.key}`, frameData)) {
      const uniformData = this.calculateMVPUniformData(
        renderable.worldMatrix,
        renderable.normalMatrix,
        frameData,
        renderable.environmentEffect,
      );
      this.device.queue.writeBuffer(mvpBuffer, 0, uniformData.buffer);
    }
    return mvpBindGroup;
  }

  /**
   * Upload a skinned renderable's joint palette at most once per frame — every primitive of
   * a character carries the same skinKey and the same matrix array.
   */
  private updateJointPalette(renderable: RenderData, frameData: FrameData): GPUBuffer {
    const { skinKey, boneMatrices } = renderable;
    if (!skinKey || !boneMatrices) {
      return this.getIdentityJointBuffer();
    }
    return this.jointPalette(renderable, skinKey, boneMatrices, frameData);
  }

  /**
   * The joint palette buffer of `skinKey`, holding `matrices` from the frame's first call on.
   * A compute stage that edits the palette asks here before anything draws: the later uploads
   * of the frame are skipped, so the edit is what every pass reads.
   */
  jointPalette(
    owner: DrawOwner,
    skinKey: string,
    matrices: Float32Array,
    frameData: Pick<FrameData, 'globalUniforms'>,
  ): GPUBuffer {
    const buffer = this.getOrCreateJointBuffer(instanceKey(owner, skinKey), matrices.byteLength);
    if (this.firstUpload(`palette:${skinKey}`, frameData)) {
      this.device.queue.writeBuffer(buffer, 0, matrices);
    }
    return buffer;
  }

  /**
   * Upload a morphed instance's weights at most once per frame. A morphed geometry drawn
   * without weights renders its rest shape (zero weights), the glTF default when mesh.weights
   * is absent.
   */
  private updateMorphWeights(
    renderable: RenderData,
    geometry: GeometryCacheItem,
    frameData: FrameData,
  ): GPUBuffer {
    const { uniformKey, morphWeights } = renderable;
    if (!geometry.morphBuffer || !morphWeights) {
      return this.getNoMorphWeightsBuffer();
    }
    const weightsId = scoped(instanceKey(renderable, uniformKey), 'morphWeights');
    const buffer = this.bufferManager.createCustomBuffer(weightsId, {
      type: BufferType.STORAGE,
      size: Math.max(16, morphWeights.byteLength),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    if (this.firstUpload(`morph:${uniformKey}`, frameData)) {
      this.device.queue.writeBuffer(buffer, 0, morphWeights);
    }
    return buffer;
  }

  /**
   * The frame's camera with an identity model, written once per frame into one buffer: the
   * MVP binding of every draw whose vertices arrive in world space (particle batches). Same
   * layout and the same jittered projection as a per-object slot.
   */
  updateWorldSpaceUniforms(frameData: FrameData): GPUBuffer {
    if (!this.worldSpaceBuffer) {
      this.worldSpaceBuffer = this.bufferManager.createCustomBuffer(
        persistent('MVP_Buffer_world_space'),
        {
          type: BufferType.UNIFORM,
          size: this.MVP_BUFFER_SIZE,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        },
      );
    }
    const frame = frameData.globalUniforms.frameCount;
    if (this.worldSpaceUploadFrame !== frame) {
      const data = this.calculateMVPUniformData(IDENTITY, IDENTITY, frameData);
      this.device.queue.writeBuffer(this.worldSpaceBuffer, 0, data.buffer);
      this.worldSpaceUploadFrame = frame;
    }
    return this.worldSpaceBuffer;
  }

  /**
   * Calculate complete MVP uniform data for one model matrix
   */
  private calculateMVPUniformData(
    modelMatrix: mat4,
    normalMatrix: mat4,
    frameData: FrameData,
    environmentEffect?: RenderEnvironmentEffect,
  ): Float32Array {
    const camera = frameData.scene.camera;
    const projectionMatrix = this.projectionFor(camera);
    const viewMatrix = camera.viewMatrix;

    // Calculate MVP matrix: Projection × View × Model
    const mvpMatrix = this.scratchMVP;
    mat4.multiply(mvpMatrix, viewMatrix, modelMatrix);
    mat4.multiply(mvpMatrix, projectionMatrix, mvpMatrix);

    // Shared by every draw: writeBuffer copies it before the next draw refills it
    const uniformData = this.uniformData;
    let offset = 0;

    // MVP matrix (16 floats)
    uniformData.set(mvpMatrix, offset);
    offset += this.FLOATS_PER_MATRIX;

    // Model matrix (16 floats)
    uniformData.set(modelMatrix, offset);
    offset += this.FLOATS_PER_MATRIX;

    // View matrix (16 floats)
    uniformData.set(viewMatrix, offset);
    offset += this.FLOATS_PER_MATRIX;

    // Projection matrix (16 floats)
    uniformData.set(projectionMatrix, offset);
    offset += this.FLOATS_PER_MATRIX;

    // Normal matrix (16 floats)
    uniformData.set(normalMatrix, offset);
    offset += this.FLOATS_PER_MATRIX;

    // Camera position (4 floats: xyz + padding)
    uniformData[offset++] = camera.position[0];
    uniformData[offset++] = camera.position[1];
    uniformData[offset++] = camera.position[2];
    uniformData[offset++] = 0.0; // padding

    // Camera forward (4 floats: xyz + the distance to the camera's target along it)
    uniformData[offset++] = camera.forward[0];
    uniformData[offset++] = camera.forward[1];
    uniformData[offset++] = camera.forward[2];
    uniformData[offset++] = Math.hypot(
      camera.target[0] - camera.position[0],
      camera.target[1] - camera.position[1],
      camera.target[2] - camera.position[2],
    );

    // Camera up (4 floats: xyz + padding)
    uniformData[offset++] = camera.up[0];
    uniformData[offset++] = camera.up[1];
    uniformData[offset++] = camera.up[2];
    uniformData[offset++] = 0.0; // padding

    // Camera right (4 floats: xyz + padding)
    uniformData[offset++] = camera.right[0];
    uniformData[offset++] = camera.right[1];
    uniformData[offset++] = camera.right[2];
    uniformData[offset++] = 0.0; // padding

    // The draw's weather (4 floats) and waterline height (4 floats: x + padding); absent: dry
    if (environmentEffect) {
      uniformData[offset] = environmentEffect.rain;
      uniformData[offset + 1] = environmentEffect.wet;
      uniformData[offset + 2] = environmentEffect.wetGlobal;
      uniformData[offset + 3] = environmentEffect.snow;
      uniformData[offset + 4] = environmentEffect.waterlineY;
    } else {
      uniformData.fill(0, offset);
    }

    return uniformData;
  }
}

/**
 * What a draw's group-1 bind group depends on besides its skin (constant per draw instance):
 * the draw instance, and for a morphed primitive the geometry whose targets it binds. A pass
 * rebinds group 1 when this changes — the uniformKey alone would carry one primitive's morph
 * targets over to the next primitive of the same instance.
 */
export function mvpBindingKey(renderable: RenderData, geometry: GeometryCacheItem): string {
  return geometry.morphBuffer
    ? `${renderable.uniformKey}|${renderable.geometryId}`
    : renderable.uniformKey;
}
