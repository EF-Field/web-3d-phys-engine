import { FrameData } from '@renderer/frame/types';
import { BindGroupManager } from '@renderer/webGPU/core/BindGroupManager';
import { GeometryManager } from '@renderer/webGPU/core/GeometryManager';
import { getOrCreateHGRPOutlineBindGroupLayout } from './HGRPMaterialResources';
import type { ForwardStageGlobals } from '@renderer/webGPU/core/materialFamily';
import { MVPUniformManager, mvpBindingKey } from '@renderer/webGPU/core/MVPUniformManager';
import {
  RenderPipelineCache,
  RenderPipelineRequest,
} from '@renderer/webGPU/core/pipeline/PipelineCache';
import { createGltfVertexBufferLayout } from '@renderer/webGPU/core/pipeline/vertexLayouts';
import { ShaderManager } from '@renderer/webGPU/core/shaders/ShaderManager';
import { HGRP_STENCIL_EYE_BIT, HGRPMaterialDescriptor, hgrpPermutationEnables } from './material';
import { getOrCreateHGRPOutlineDissolveBindGroupLayout } from './HGRPDissolveResources';
import { HGRP_OUTLINE_DISSOLVE_SHADER_ID, HGRP_OUTLINE_SHADER_ID } from './shaderModules';
import { Inject, ServiceTokens } from '@renderer/webGPU/core/decorators';
import { WebGPUContext } from '@renderer/webGPU/core/WebGPUContext';
import { DrawItem, drawBindGroup } from '@renderer/webGPU/renderer/frame/DrawListBuilder';
import { drawGeometryId } from '@renderer/webGPU/core/drawOwnership';
import { HGRPMaterialBinder } from './HGRPMaterialBinder';
import { getOrCreateShadingFrameBindGroupLayout } from '@renderer/webGPU/core/shadingResources';
import { sceneDepthCompare } from '@renderer/frame/sceneDepth';

/**
 * Depth comparison of one material's outline hull, from `_OutlineZTest`.
 *
 * The preset carries a Unity CompareFunction: 0 Disabled, 1 Never, 2 Less, 3 Equal,
 * 4 LEqual, 5 Greater, 6 NotEqual, 7 GEqual, 8 Always.
 *
 * **Equal is deliberately not copied literally.** Across the six converted characters the
 * only values that occur are 4 (22 materials) and 3 (6 materials, every character's hair but
 * Pelica's). In HGRP, Equal pairs with a PreZ pass that has already laid the hull's own depth
 * down, so the color pass shades exactly the fragments the prepass kept. This renderer draws
 * the hull once and never writes its depth beforehand, so Equal would reject the entire shell
 * and the hair outline would vanish. The faithful translation of "the fragments the prepass
 * would have kept" into a single-pass structure is "the fragments that pass the depth test",
 * which is LEqual. Recorded as a deviation in learnings hgrp-guess-ledger.md.
 */
function outlineDepthCompare(material: HGRPMaterialDescriptor | undefined): GPUCompareFunction {
  switch (material?.floats._OutlineZTest) {
    case 1:
      return 'never';
    case 2:
      return 'less';
    case 5:
      return 'greater';
    case 6:
      return 'not-equal';
    case 7:
      return 'greater-equal';
    case 0:
    case 8:
      return 'always';
    // 3 (Equal, see above) and 4 (LEqual), plus the absent case: the preset's dominant value
    default:
      return 'less-equal';
  }
}

/**
 * The hair's hull, like the hair itself, skips every pixel the eye group stamped (the
 * CharacterOutline pass on hair: Ref 16, ReadMask 16, NotEqual — hgrp-shading-model §5), so no
 * stroke runs across a brow or an iris showing through the bangs. Other hulls use the pass default.
 */
function isHairHull(material: HGRPMaterialDescriptor | undefined): boolean {
  return material?.variant === 'CharacterNPR_Hair';
}

// A dissolving material's hull dissolves with it, through the outline module that carries
// the dissolve hook and binds its noise.
function isDissolving(material: HGRPMaterialDescriptor | undefined): boolean {
  return !!material && hgrpPermutationEnables(material.permutation, 'characterDissolve');
}

const HAIR_HULL_STENCIL: Partial<GPUDepthStencilState> = {
  stencilFront: { compare: 'not-equal' },
  stencilBack: { compare: 'not-equal' },
  stencilReadMask: HGRP_STENCIL_EYE_BIT,
};

/**
 * HGRP Outline Stage
 *
 * Draws the inverted-hull outline lists inside the forward render pass (same attachments, so
 * this is a draw stage of ForwardPass, not a render pass of its own). The pipelines are built
 * here rather than through the semantic pipeline key, which cannot express front-face culling;
 * per-material state is the outline bind group (material uniform + base map + masks) resolved
 * by HGRPMaterialBinder, plus the depth comparison the material's _OutlineZTest asks for and the
 * hair hull's stencil yield.
 */
export class HGRPOutlineStage {
  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.WEBGPU_CONTEXT) private accessor context!: WebGPUContext;
  @Inject(ServiceTokens.SHADER_MANAGER) private accessor shaderManager!: ShaderManager;
  @Inject(ServiceTokens.BIND_GROUP_MANAGER) private accessor bindGroupManager!: BindGroupManager;
  private readonly hgrpBinder = new HGRPMaterialBinder();
  @Inject(ServiceTokens.MVP_UNIFORM_MANAGER) private accessor mvpUniformManager!: MVPUniformManager;
  @Inject(ServiceTokens.GEOMETRY_MANAGER) private accessor geometryManager!: GeometryManager;

  // One pipeline per distinct (depth comparison, hair yield) the frame's materials ask for.
  // The whole current roster collapses to two entries; the map exists so a preset value
  // outside that set lands on its own pipeline instead of being silently rendered wrong.
  private readonly pipelines = new RenderPipelineCache(() => this.device);

  // The frame group carries the prepass depth (its size is the half-pixel floor of the stroke
  // width) and the scene lighting the stroke color is lit with.
  constructor(private readonly globals: ForwardStageGlobals) {}

  /**
   * What prepare resolves for these hulls, built ahead of the frame that first draws them:
   * the pipelines compile off the frame (RenderPipelineCache).
   */
  async preload(items: DrawItem[]): Promise<void> {
    const compiling: Promise<unknown>[] = [];
    const bound = new Set<string>();
    for (const { renderable } of items) {
      compiling.push(
        this.pipelines.compile(this.pipelineRequestFor(hgrpMaterialOf(renderable.material))),
      );
      this.geometryManager.drawGeometry(drawGeometryId(renderable), renderable.geometryData);
      if (!bound.has(renderable.materialKey)) {
        bound.add(renderable.materialKey);
        await this.hgrpBinder.ensureOutlineBindGroup(renderable);
      }
    }
    await Promise.all(compiling);
  }

  async prepare(items: DrawItem[]): Promise<void> {
    const bound = new Map<string, GPUBindGroup>();
    for (const item of items) {
      const { renderable } = item;
      const material = hgrpMaterialOf(renderable.material);
      item.pipeline = this.pipelines.get(this.pipelineRequestFor(material));
      item.geometry = this.geometryManager.drawGeometry(
        drawGeometryId(renderable),
        renderable.geometryData,
      );
      let bindGroup = bound.get(renderable.materialKey);
      if (!bindGroup) {
        bindGroup = await this.hgrpBinder.ensureOutlineBindGroup(renderable);
        bound.set(renderable.materialKey, bindGroup);
      }
      item.bindGroup = bindGroup;
    }
  }

  /**
   * Encode one hull list. Called twice per frame — the opaque materials' hulls between the
   * opaque and transparent walks, the blend materials' after the transparent walk (each hull
   * needs its own object's depth already down; see DrawLists.transparentOutline). The caller's
   * encode-state cache is invalid afterwards, since this stage binds its own pipeline/groups
   * and stencil reference.
   */
  encode(renderPass: GPURenderPassEncoder, items: DrawItem[], frameData: FrameData): void {
    if (items.length === 0) {
      return;
    }

    let boundPipeline: GPURenderPipeline | undefined;
    let boundMaterialKey: string | undefined;
    let boundGeometryId: string | undefined;
    let boundMvpKey: string | undefined;
    renderPass.setBindGroup(3, this.globals.getFrameBindGroup());
    // Only the hair hull tests the stencil, against the eye bit
    renderPass.setStencilReference(HGRP_STENCIL_EYE_BIT);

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
        // Same uniformKey as the base draw: updateMVPUniforms returns the shared bind group,
        // its data already uploaded this frame.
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

  private pipelineRequestFor(material: HGRPMaterialDescriptor | undefined): RenderPipelineRequest {
    return this.pipelineRequest(
      outlineDepthCompare(material),
      isHairHull(material),
      isDissolving(material),
    );
  }

  private pipelineRequest(
    depthCompare: GPUCompareFunction,
    hairHull: boolean,
    dissolve: boolean,
  ): RenderPipelineRequest {
    const key = `${depthCompare}:${hairHull ? 'hair' : 'body'}${dissolve ? ':dissolve' : ''}`;
    return {
      key: key,
      describe: () => {
        const shaderModule = this.shaderManager.getShaderModule(
          dissolve ? HGRP_OUTLINE_DISSOLVE_SHADER_ID : HGRP_OUTLINE_SHADER_ID,
        );
        if (!shaderModule) {
          throw new Error('HGRP outline shader module not compiled');
        }

        const timeLayout = this.bindGroupManager.getBindGroupLayout('timeBindGroupLayout');
        const mvpLayout = this.bindGroupManager.getBindGroupLayout('mvpBindGroupLayout');
        if (!timeLayout || !mvpLayout) {
          throw new Error('Time/MVP bind group layouts not found for the outline pipeline');
        }
        const outlineLayout = dissolve
          ? getOrCreateHGRPOutlineDissolveBindGroupLayout(this.bindGroupManager)
          : getOrCreateHGRPOutlineBindGroupLayout(this.bindGroupManager);
        const frameLayout = getOrCreateShadingFrameBindGroupLayout(this.bindGroupManager);

        return {
          label: `hgrp_outline_pipeline_${key}`,
          layout: this.device.createPipelineLayout({
            label: 'hgrp_outline_pipeline_layout',
            bindGroupLayouts: [timeLayout, mvpLayout, outlineLayout, frameLayout],
          }),
          vertex: {
            module: shaderModule,
            entryPoint: 'vs_main',
            buffers: [createGltfVertexBufferLayout()],
          },
          fragment: {
            module: shaderModule,
            entryPoint: 'fs_main',
            // Blended by the stroke's coverage (hgrp_outline.wgsl): a sub-pixel stroke drawn
            // one pixel wide
            targets: [
              {
                format: this.context.getSceneColorFormat(),
                blend: {
                  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
                  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
                },
              },
            ],
          },
          // Inverted hull: cull the front faces so only the extruded back-facing shell shows
          primitive: { topology: 'triangle-list', cullMode: 'front', frontFace: 'ccw' },
          depthStencil: {
            format: this.context.getDepthStencilFormat(),
            depthWriteEnabled: true,
            depthCompare: sceneDepthCompare(depthCompare),
            ...(hairHull ? HAIR_HULL_STENCIL : {}),
          },
        };
      },
    };
  }
}

function hgrpMaterialOf(
  material: DrawItem['renderable']['material'],
): HGRPMaterialDescriptor | undefined {
  return material.materialType === 'hgrp' ? (material as HGRPMaterialDescriptor) : undefined;
}
