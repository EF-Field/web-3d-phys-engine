import { FrameData } from '@renderer/frame/types';
import { sceneDepthCompare } from '@renderer/frame/sceneDepth';
import { BindGroupManager } from '@renderer/webGPU/core/BindGroupManager';
import { Inject, ServiceTokens } from '@renderer/webGPU/core/decorators';
import { drawGeometryId } from '@renderer/webGPU/core/drawOwnership';
import { GeometryManager } from '@renderer/webGPU/core/GeometryManager';
import type { ForwardStageGlobals } from '@renderer/webGPU/core/materialFamily';
import { MVPUniformManager } from '@renderer/webGPU/core/MVPUniformManager';
import {
  RenderPipelineCache,
  type RenderPipelineRequest,
} from '@renderer/webGPU/core/pipeline/PipelineCache';
import { createGltfVertexBufferLayout } from '@renderer/webGPU/core/pipeline/vertexLayouts';
import { ShaderManager } from '@renderer/webGPU/core/shaders/ShaderManager';
import { getOrCreateShadingFrameBindGroupLayout } from '@renderer/webGPU/core/shadingResources';
import { WebGPUContext } from '@renderer/webGPU/core/WebGPUContext';
import type { DrawItem } from '@renderer/webGPU/renderer/frame/DrawListBuilder';
import type { WuwaMaterialDescriptor } from './material/descriptor';
import { WuwaMaterialBinder } from './binder';
import { encodeItems } from './encodeItems';
import { wuwaMaterialBindGroupLayout } from './resources';

/** The stage list of the opaque walk's parts whose depth is laid ahead of it. */
export const WUWA_PREDRAW_LIST = { depthPredraw: 'depthPredraw' } as const;

// WUWA_STEP_PREDRAW of shaders/lighting/wuwa_through.wgsl
const STEP_PREDRAW = 4;

/**
 * Whether a part's main draw can drop a texel: the alpha clip (which the fur cards' strands go
 * through) and sheer cloth's coverage. The rest clip nothing.
 */
function clips(material: WuwaMaterialDescriptor): boolean {
  return material.alphaMode === 'mask' || material.through === 'sheer';
}

/**
 * Depth-only pre-draws of the opaque walk's parts, encoded at the head of the forward pass into
 * its depth. Their main draws then test Equal and write no depth, so of the layers a character is
 * made of — body, cloth, coat, hair — one is shaded per pixel. Every main shader holds a discard,
 * which takes the early depth test from a draw that writes depth: without the pre-draw each layer
 * over a pixel runs its whole shading.
 *
 * A pre-draw is the main draw's own module, so both land on the same depth (the vertex stage's
 * position is invariant): its fragment at the pre-draw step, which clips what the walk clips and
 * shades nothing, or the empty fragment for a part that clips nothing.
 */
export class WuwaDepthPredraw {
  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.WEBGPU_CONTEXT) private accessor context!: WebGPUContext;
  @Inject(ServiceTokens.SHADER_MANAGER) private accessor shaderManager!: ShaderManager;
  @Inject(ServiceTokens.BIND_GROUP_MANAGER) private accessor bindGroupManager!: BindGroupManager;
  @Inject(ServiceTokens.MVP_UNIFORM_MANAGER) private accessor mvpUniformManager!: MVPUniformManager;
  @Inject(ServiceTokens.GEOMETRY_MANAGER) private accessor geometryManager!: GeometryManager;

  private readonly pipelines = new RenderPipelineCache(() => this.device);

  constructor(
    private readonly globals: ForwardStageGlobals,
    private readonly binder: WuwaMaterialBinder,
  ) {}

  async preload(items: DrawItem[]): Promise<void> {
    await this.prepare(items);
    await Promise.all(items.map((item) => this.pipelines.compile(this.request(item))));
  }

  async prepare(items: DrawItem[]): Promise<void> {
    for (const item of items) {
      const { renderable } = item;
      item.geometry = this.geometryManager.drawGeometry(
        drawGeometryId(renderable),
        renderable.geometryData,
      );
      item.bindGroup = this.binder.ensureMaterialBindGroup(renderable);
    }
  }

  /** Must precede the opaque walk, whose main draws test Equal against the depth this leaves. */
  encode(renderPass: GPURenderPassEncoder, items: DrawItem[], frameData: FrameData): void {
    encodeItems(renderPass, items, frameData, {
      mvpUniformManager: this.mvpUniformManager,
      frameBindGroup: this.globals.getFrameBindGroup(),
      stencilReference: 0,
      pipelineOf: (item) => this.pipelines.get(this.request(item)),
    });
  }

  private request({ renderable }: DrawItem): RenderPipelineRequest {
    const material = renderable.material as WuwaMaterialDescriptor;
    const shaderId = material.customShaderId;
    const clipping = clips(material);
    const cullMode: GPUCullMode = material.doubleSided ? 'none' : 'back';
    const key = `wuwa_predraw:${shaderId}:${clipping ? 'clip' : 'solid'}:${cullMode}`;
    return {
      key,
      describe: () => {
        const module = this.shaderManager.getShaderModule(shaderId);
        if (!module) throw new Error(`Wuwa shader module ${shaderId} not compiled`);
        const timeLayout = this.bindGroupManager.getBindGroupLayout('timeBindGroupLayout');
        const mvpLayout = this.bindGroupManager.getBindGroupLayout('mvpBindGroupLayout');
        if (!timeLayout || !mvpLayout) {
          throw new Error('Time/MVP bind group layouts not found for the wuwa depth pre-draw');
        }
        return {
          label: `wuwa_predraw_pipeline:${key}`,
          layout: this.device.createPipelineLayout({
            label: 'wuwa_predraw_pipeline_layout',
            bindGroupLayouts: [
              timeLayout,
              mvpLayout,
              wuwaMaterialBindGroupLayout(this.bindGroupManager),
              getOrCreateShadingFrameBindGroupLayout(this.bindGroupManager),
            ],
          }),
          vertex: { module, entryPoint: 'vs_main', buffers: [createGltfVertexBufferLayout()] },
          // The pass's color attachment must be declared; nothing is written to it
          fragment: clipping
            ? {
                module,
                entryPoint: 'fs_main',
                constants: { WUWA_THROUGH_STEP: STEP_PREDRAW },
                targets: [{ format: this.context.getSceneColorFormat(), writeMask: 0 }],
              }
            : {
                module,
                entryPoint: 'fs_depth_solid',
                targets: [{ format: this.context.getSceneColorFormat(), writeMask: 0 }],
              },
          primitive: { topology: 'triangle-list', cullMode, frontFace: 'ccw' },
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
