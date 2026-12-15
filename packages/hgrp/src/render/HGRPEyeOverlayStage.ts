import { FrameData } from '@renderer/frame/types';
import { HGRPMaterialDescriptor, hgrpStencilRef } from './material';
import { BindGroupManager } from '@renderer/webGPU/core/BindGroupManager';
import { GeometryManager } from '@renderer/webGPU/core/GeometryManager';
import { getOrCreateHGRPMaterialBindGroupLayout, hgrpStencilState } from './HGRPMaterialResources';
import { MaterialBinder } from '@renderer/webGPU/core/MaterialBinder';
import { MVPUniformManager, mvpBindingKey } from '@renderer/webGPU/core/MVPUniformManager';
import {
  RenderPipelineCache,
  RenderPipelineRequest,
} from '@renderer/webGPU/core/pipeline/PipelineCache';
import { createGltfVertexBufferLayout } from '@renderer/webGPU/core/pipeline/vertexLayouts';
import { hgrpPassShaderId } from './shaderModules';
import { ShaderManager } from '@renderer/webGPU/core/shaders/ShaderManager';
import { Inject, ServiceTokens } from '@renderer/webGPU/core/decorators';
import { WebGPUContext } from '@renderer/webGPU/core/WebGPUContext';
import { DrawItem, drawBindGroup } from '@renderer/webGPU/renderer/frame/DrawListBuilder';
import type { ForwardStageGlobals } from '@renderer/webGPU/core/materialFamily';
import { drawGeometryId } from '@renderer/webGPU/core/drawOwnership';
import { getOrCreateShadingFrameBindGroupLayout } from '@renderer/webGPU/core/shadingResources';

/**
 * HGRP Eye Overlay Stage
 *
 * Draws the iris at its own depth after the opaque walk and the bangs, so the hair in front
 * of an eye covers it and its stencil stamp does not open the brow cut-out there.
 *
 * Fragment shading is the shared Eye-variant path with the regular variant bind groups;
 * only the depth-write state and the place in the pass differ, which the semantic pipeline key
 * cannot express — so the pipelines are pass-private (same rule as HGRPOutlineStage), one
 * per Eye permutation met (the shader and the group-2 layout follow the material's
 * permutation, so an iris with a matcap and a brow with a LUT are two pipelines).
 */
export class HGRPEyeOverlayStage {
  private readonly pipelines = new RenderPipelineCache(() => this.device);

  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.WEBGPU_CONTEXT) private accessor context!: WebGPUContext;
  @Inject(ServiceTokens.SHADER_MANAGER) private accessor shaderManager!: ShaderManager;
  @Inject(ServiceTokens.BIND_GROUP_MANAGER) private accessor bindGroupManager!: BindGroupManager;
  @Inject(ServiceTokens.MATERIAL_BINDER) private accessor materialBinder!: MaterialBinder;
  @Inject(ServiceTokens.MVP_UNIFORM_MANAGER) private accessor mvpUniformManager!: MVPUniformManager;
  @Inject(ServiceTokens.GEOMETRY_MANAGER) private accessor geometryManager!: GeometryManager;

  constructor(private readonly globals: ForwardStageGlobals) {}

  /**
   * What prepare resolves for these draws, built ahead of the frame that first draws them:
   * the pipelines compile off the frame (RenderPipelineCache).
   */
  async preload(items: DrawItem[]): Promise<void> {
    const compiling: Promise<unknown>[] = [];
    const bound = new Set<string>();
    for (const { renderable } of items) {
      const material = renderable.material as HGRPMaterialDescriptor;
      compiling.push(this.pipelines.compile(this.pipelineRequest(material)));
      this.geometryManager.drawGeometry(drawGeometryId(renderable), renderable.geometryData);
      if (!bound.has(renderable.materialKey)) {
        bound.add(renderable.materialKey);
        await this.materialBinder.ensureMaterialBindings(renderable);
      }
    }
    await Promise.all(compiling);
  }

  async prepare(items: DrawItem[]): Promise<void> {
    const bound = new Map<string, GPUBindGroup | undefined>();

    for (const item of items) {
      const { renderable } = item;
      item.pipeline = this.pipelines.get(
        this.pipelineRequest(renderable.material as HGRPMaterialDescriptor),
      );
      item.geometry = this.geometryManager.drawGeometry(
        drawGeometryId(renderable),
        renderable.geometryData,
      );
      let bindGroup = bound.get(renderable.materialKey);
      if (!bindGroup) {
        bindGroup = (await this.materialBinder.ensureMaterialBindings(renderable)).group2;
        bound.set(renderable.materialKey, bindGroup);
      }
      item.bindGroup = bindGroup;
    }
  }

  /**
   * Encode the overlay draws. Runs after the opaque/outline walks and before transparent
   * (the translucent eye-white shadow shell blends on top); the caller's encode-state cache
   * is invalid afterwards. Items arrive sorted by materialKey, so pipeline switches are
   * bounded by the number of materials.
   */
  encode(renderPass: GPURenderPassEncoder, items: DrawItem[], frameData: FrameData): void {
    if (items.length === 0) {
      return;
    }

    renderPass.setBindGroup(3, this.globals.getFrameBindGroup());

    let boundPipeline: GPURenderPipeline | undefined;
    let boundMaterialKey: string | undefined;
    let boundGeometryId: string | undefined;
    let boundMvpKey: string | undefined;

    for (const item of items) {
      const { renderable } = item;
      const geometry = item.geometry!;

      if (item.pipeline !== boundPipeline) {
        renderPass.setPipeline(item.pipeline!);
        boundPipeline = item.pipeline;
      }
      if (renderable.materialKey !== boundMaterialKey) {
        renderPass.setBindGroup(2, drawBindGroup(item));
        renderPass.setStencilReference(
          hgrpStencilRef(renderable.material as HGRPMaterialDescriptor),
        );
        boundMaterialKey = renderable.materialKey;
      }
      if (renderable.geometryId !== boundGeometryId) {
        renderPass.setVertexBuffer(0, geometry.vertexBuffer);
        renderPass.setIndexBuffer(geometry.indexBuffer, geometry.indexFormat);
        boundGeometryId = renderable.geometryId;
      }
      const mvpKey = mvpBindingKey(renderable, geometry);
      if (mvpKey !== boundMvpKey) {
        const mvpBindGroup = this.mvpUniformManager.updateMVPUniforms(
          renderable,
          geometry,
          frameData,
        );
        renderPass.setBindGroup(1, mvpBindGroup);
        boundMvpKey = mvpKey;
      }

      renderPass.drawIndexed(geometry.indexCount);
    }
  }

  private pipelineRequest(material: HGRPMaterialDescriptor): RenderPipelineRequest {
    const shaderId = hgrpPassShaderId('eyeOverlay', material.permutation);
    return {
      key: shaderId,
      describe: () => {
        const shaderModule = this.shaderManager.getShaderModule(shaderId);

        const timeLayout = this.bindGroupManager.getBindGroupLayout('timeBindGroupLayout');
        const mvpLayout = this.bindGroupManager.getBindGroupLayout('mvpBindGroupLayout');
        if (!timeLayout || !mvpLayout) {
          throw new Error('Time/MVP bind group layouts not found for the eye overlay pipeline');
        }
        const eyeLayout = getOrCreateHGRPMaterialBindGroupLayout(
          this.bindGroupManager,
          material.permutation,
        );
        const frameLayout = getOrCreateShadingFrameBindGroupLayout(this.bindGroupManager);

        return {
          label: `hgrp_eye_overlay_pipeline:${shaderId}`,
          layout: this.device.createPipelineLayout({
            label: `hgrp_eye_overlay_pipeline_layout:${shaderId}`,
            bindGroupLayouts: [timeLayout, mvpLayout, eyeLayout, frameLayout],
          }),
          vertex: {
            module: shaderModule,
            entryPoint: 'vs_main',
            buffers: [createGltfVertexBufferLayout()],
          },
          fragment: {
            module: shaderModule,
            entryPoint: 'fs_main',
            targets: [{ format: this.context.getSceneColorFormat() }],
          },
          primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
          depthStencil: {
            format: this.context.getDepthStencilFormat(),
            // The lid, lashes and hair in front of the iris cover it by depth alone.
            depthWriteEnabled: false,
            depthCompare: 'less',
            // The iris stamps its stencil group like its opaque draw would, so the overlay-shadow
            // shell gated on eye pixels (_ShadowOverIris 20) finds it.
            ...hgrpStencilState('stamp'),
          },
        };
      },
    };
  }
}
