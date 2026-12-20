import { FrameData } from '@renderer/frame/types';
import { hgrpDiscards, hgrpFurPrepass, HGRPMaterialDescriptor } from './material';
import { BindGroupManager } from '@renderer/webGPU/core/BindGroupManager';
import { GeometryManager } from '@renderer/webGPU/core/GeometryManager';
import { getOrCreateHGRPMaterialBindGroupLayout } from './HGRPMaterialResources';
import { MaterialBinder } from '@renderer/webGPU/core/MaterialBinder';
import { MVPUniformManager, mvpBindingKey } from '@renderer/webGPU/core/MVPUniformManager';
import {
  RenderPipelineCache,
  RenderPipelineRequest,
} from '@renderer/webGPU/core/pipeline/PipelineCache';
import { createGltfVertexBufferLayout } from '@renderer/webGPU/core/pipeline/vertexLayouts';
import { hgrpDepthPrepassShaderId, hgrpPassShaderId } from './shaderModules';
import { ShaderManager } from '@renderer/webGPU/core/shaders/ShaderManager';
import { Inject, ServiceTokens } from '@renderer/webGPU/core/decorators';
import { WebGPUContext } from '@renderer/webGPU/core/WebGPUContext';
import { DrawItem, drawBindGroup } from '@renderer/webGPU/renderer/frame/DrawListBuilder';
import type { ForwardStageGlobals } from '@renderer/webGPU/core/materialFamily';
import { drawGeometryId } from '@renderer/webGPU/core/drawOwnership';
import { getOrCreateShadingFrameBindGroupLayout } from '@renderer/webGPU/core/shadingResources';
import { sceneDepthCompare } from '@renderer/frame/sceneDepth';

/**
 * HGRP Depth Prepass Stage
 *
 * Depth-only pre-draws of the character's opaque and alpha-tested materials, encoded at the head
 * of the forward pass into its depth. Their main draws in the opaque walk then test Equal and
 * write no depth, so the early depth test leaves one surface per pixel to shade. Each pre-draw
 * discards exactly what its main draw discards (passes/hgrp_depth_prepass.wgsl); a material that
 * discards nothing runs an empty fragment (render/material hgrpDiscards).
 *
 * The opaque fur (hgrpFurPrepass) is always drawn this way, its dithered strand coverage
 * discarding here and nowhere else (passes/hgrp_fur_prepass.wgsl); the other materials
 * (hgrpDepthPrepass) follow HGRPRenderSettings.depthPrepass. For the fur that is the
 * game's structure (PreGBuffer cut, forward _ZTest Equal); shading the cut in the main draw
 * instead runs the full shading for every shell over a pixel — 19 on purrche's hood — since a
 * discarding shader loses the early test, and under WGSL's demote-to-helper discard the
 * discarded invocations still run to the end.
 *
 * Same vertex stage and bind groups as the material; only the fragment and the attachment
 * state differ, which the semantic pipeline key cannot express — so the pipelines are
 * pass-private, one per permutation, fragment entry and cull mode.
 */
export class HGRPDepthPrepassStage {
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
   * Encode the pre-draws. Must precede the opaque walk, whose main draws of the same materials
   * test Equal against the depth these leave; the caller's encode-state cache is invalid afterwards.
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
    const fur = hgrpFurPrepass(material);
    const shaderId = fur
      ? hgrpPassShaderId('furPrepass', material.permutation)
      : hgrpDepthPrepassShaderId(material.permutation);
    const entryPoint = fur || hgrpDiscards(material) ? 'fs_main' : 'fs_solid';
    const cullMode: GPUCullMode = material.cullMode;
    const key = `${shaderId}:${entryPoint}:${cullMode}`;
    return {
      key: key,
      describe: () => {
        const shaderModule = this.shaderManager.getShaderModule(shaderId);

        const timeLayout = this.bindGroupManager.getBindGroupLayout('timeBindGroupLayout');
        const mvpLayout = this.bindGroupManager.getBindGroupLayout('mvpBindGroupLayout');
        if (!timeLayout || !mvpLayout) {
          throw new Error(
            'Time/MVP bind group layouts not found for the HGRP depth prepass pipeline',
          );
        }

        return {
          label: `hgrp_depth_prepass_pipeline:${key}`,
          layout: this.device.createPipelineLayout({
            label: `hgrp_depth_prepass_pipeline_layout:${shaderId}`,
            bindGroupLayouts: [
              timeLayout,
              mvpLayout,
              getOrCreateHGRPMaterialBindGroupLayout(this.bindGroupManager, material.permutation),
              getOrCreateShadingFrameBindGroupLayout(this.bindGroupManager),
            ],
          }),
          vertex: {
            module: shaderModule,
            entryPoint: 'vs_main',
            buffers: [createGltfVertexBufferLayout()],
          },
          // The pass's color attachment must be declared; nothing is written to it.
          fragment: {
            module: shaderModule,
            entryPoint,
            targets: [{ format: this.context.getSceneColorFormat(), writeMask: 0 }],
          },
          primitive: { topology: 'triangle-list', cullMode, frontFace: 'ccw' },
          // The stencil stamp is the main draw's: it runs on exactly the pixels this pre-draw keeps.
          depthStencil: {
            format: this.context.getDepthStencilFormat(),
            depthWriteEnabled: true,
            depthCompare: sceneDepthCompare('less'),
          },
        };
      },
    };
  }
}
