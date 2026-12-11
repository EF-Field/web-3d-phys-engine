import { FrameData } from '../../../frame/types';
import { BindGroupManager } from '../../core/BindGroupManager';
import { Inject, ServiceTokens } from '../../core/decorators';
import type { MaterialFamilies } from '../../core/materialFamily';
import { ParticleBufferManager } from '../../core/ParticleBufferManager';
import { gpuBlendStateFor } from '../../core/pipeline/blendStates';
import {
  createParticleInstanceBufferLayout,
  createParticleShapeBufferLayout,
} from '../../core/pipeline/vertexLayouts';
import { hasOddFlipMesh } from '../../core/pipeline/particlePipeline';
import { RenderPipelineCache, RenderPipelineRequest } from '../../core/pipeline/PipelineCache';
import { ShaderManager } from '../../core/shaders/ShaderManager';
import { MATERIAL_BIND_GROUP_LAYOUT_ID } from '../../core/standardMaterialLayout';
import { WebGPUContext } from '../../core/WebGPUContext';
import { ParticleDrawItem } from '../frame/DrawListBuilder';
import { getOrCreateShadingFrameBindGroupLayout } from '../../core/shadingResources';

/**
 * Particle Stage
 *
 * Resolves and draws ParticleBatch items inside the forward pass's opaque and transparent walks
 * (same attachments, interleaved with meshes in sort order — so a draw stage, not a pass). One
 * instanced draw per batch: buffer 0 is the shape (unit quad or particle mesh), buffer 1 the
 * batch's instance records, group 1 the world-space camera plus the batch uniforms. Groups 2/3
 * are the material family's, bound by the walk by materialKey like a mesh's. The pipelines are
 * built here because a particle pipeline differs from a mesh one in what the semantic mesh key
 * cannot express (an instance buffer, opaque vs depth-read-only particle state); they are cached
 * by particlePipelineKey.
 */
export class ParticleStage {
  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.WEBGPU_CONTEXT) private accessor context!: WebGPUContext;
  @Inject(ServiceTokens.SHADER_MANAGER) private accessor shaderManager!: ShaderManager;
  @Inject(ServiceTokens.BIND_GROUP_MANAGER) private accessor bindGroupManager!: BindGroupManager;
  @Inject(ServiceTokens.PARTICLE_BUFFER_MANAGER)
  private accessor particleBuffers!: ParticleBufferManager;
  @Inject(ServiceTokens.MATERIAL_FAMILIES) private accessor families!: MaterialFamilies;

  private readonly pipelines = new RenderPipelineCache(() => this.device);

  /**
   * What prepare resolves for a batch that does not draw yet — its pipeline, compiled off the
   * frame (RenderPipelineCache), and its shape — so the frame it first draws in finds them.
   */
  async preload(item: ParticleDrawItem): Promise<void> {
    this.particleBuffers.getShape(item.particle);
    await this.pipelines.compile(this.pipelineRequest(item));
  }

  /** Resolve the item's pipeline, shape and group 1, and upload its instances. */
  prepare(item: ParticleDrawItem, frameData: FrameData): void {
    item.pipeline = this.pipelines.get(this.pipelineRequest(item));
    item.shape = this.particleBuffers.getShape(item.particle);
    item.instanceBuffer = this.particleBuffers.uploadInstances(item.particle);
    item.transform = this.particleBuffers.updateTransformBindGroup(item.particle, frameData);
  }

  /**
   * Encode one prepared batch. Sets the pipeline, group 1, both vertex buffers and the index
   * buffer — the caller's cached state for those is invalid afterwards; groups 2/3 (the
   * material) are the caller's.
   */
  encode(renderPass: GPURenderPassEncoder, item: ParticleDrawItem): void {
    const shape = item.shape!;
    renderPass.setPipeline(item.pipeline!);
    renderPass.setBindGroup(1, item.transform!);
    renderPass.setVertexBuffer(0, shape.vertexBuffer);
    renderPass.setVertexBuffer(1, item.instanceBuffer!);
    renderPass.setIndexBuffer(shape.indexBuffer, shape.indexFormat);
    renderPass.drawIndexed(shape.indexCount, item.particle.count);
  }

  private pipelineRequest(item: ParticleDrawItem): RenderPipelineRequest {
    return { key: item.pipelineKey, describe: () => this.describePipeline(item) };
  }

  private describePipeline(item: ParticleDrawItem): GPURenderPipelineDescriptor {
    const state = item.pipelineState;
    const timeLayout = this.bindGroupManager.getBindGroupLayout('timeBindGroupLayout');
    if (!timeLayout) {
      throw new Error('Time bind group layout not found for the particle pipeline');
    }
    const shaderModule = this.shaderManager.getShaderModule(state.shaderId);
    return {
      label: `particle_pipeline_${item.pipelineKey}`,
      layout: this.device.createPipelineLayout({
        label: `particle_pipeline_layout_${item.pipelineKey}`,
        bindGroupLayouts: [
          timeLayout,
          this.particleBuffers.getTransformBindGroupLayout(),
          ...this.materialLayouts(item),
        ],
      }),
      vertex: {
        module: shaderModule,
        entryPoint: 'vs_main',
        buffers: [
          createParticleShapeBufferLayout(state.shapeFormat),
          createParticleInstanceBufferLayout(),
        ],
      },
      fragment: {
        module: shaderModule,
        entryPoint: 'fs_main',
        targets: [
          {
            format: this.context.getSceneColorFormat(),
            blend: gpuBlendStateFor(state.blendState),
            writeMask: GPUColorWrite.ALL,
          },
        ],
      },
      primitive: {
        topology: 'triangle-list',
        cullMode: hasOddFlipMesh(item.particle) ? 'none' : state.cullMode,
        frontFace: 'ccw',
      },
      // Opaque/dither-cutout particles write depth before scene_depth_resolve; transparent
      // particles are sorted and test against the scene without writing depth.
      depthStencil: {
        format: this.context.getDepthStencilFormat(),
        depthWriteEnabled: item.depthWrite ?? state.blendState === 'replace',
        depthCompare: state.depthCompare,
        ...this.families.of(item.particle.material.materialType)?.stencilState(state.stencil),
      },
    };
  }

  // Groups 2 and 3 by material family, as the mesh pipelines lay them out
  private materialLayouts(item: ParticleDrawItem): GPUBindGroupLayout[] {
    const family = this.families.of(item.particle.material.materialType);
    if (family) {
      return [
        family.materialLayout(item.pipelineState.shaderId),
        getOrCreateShadingFrameBindGroupLayout(this.bindGroupManager),
      ];
    }
    const textureLayout = this.bindGroupManager.getBindGroupLayout('textureBindGroupLayout');
    const materialLayout = this.bindGroupManager.getBindGroupLayout(MATERIAL_BIND_GROUP_LAYOUT_ID);
    if (!textureLayout || !materialLayout) {
      throw new Error('Regular material bind group layouts not found for the particle pipeline');
    }
    return [textureLayout, materialLayout];
  }
}
