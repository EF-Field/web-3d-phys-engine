import { FrameData } from '@renderer/frame/types';
import { sceneDepthCompare } from '@renderer/frame/sceneDepth';
import { BindGroupManager } from '@renderer/webGPU/core/BindGroupManager';
import { Inject, ServiceTokens } from '@renderer/webGPU/core/decorators';
import { drawGeometryId } from '@renderer/webGPU/core/drawOwnership';
import { GeometryManager } from '@renderer/webGPU/core/GeometryManager';
import type {
  FamilyForwardStage,
  FamilyStageDraws,
  ForwardAnchor,
  ForwardStageGlobals,
} from '@renderer/webGPU/core/materialFamily';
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
import { WuwaMaterialBinder } from './binder';
import { encodeItems } from './encodeItems';
import {
  WUWA_BANGS_LIST,
  WUWA_OUTSIDE_STAMP_REF,
  WuwaBangsPasses,
  wuwaOutsideStampStencil,
} from './WuwaBangsPasses';
import { WUWA_PREDRAW_LIST, WuwaDepthPredraw } from './WuwaDepthPredraw';
import { WUWA_THROUGH_LIST, WuwaThroughPasses } from './WuwaThroughPasses';
import { wuwaOutlineBindGroupLayout } from './resources';
import { WUWA_OUTLINE_SHADER_ID } from './shaderModules';

/** The family's stage lists (MaterialDrawRoute.stageLists). */
export const WUWA_STAGE_LIST = {
  /**
   * The outline hulls of the opaque parts whose section has an OL_* pass, encoded right after the
   * opaque walk: what keeps a hull to the silhouette ring is its own part's depth, already down.
   */
  outline: 'outline',
  ...WUWA_PREDRAW_LIST,
  ...WUWA_BANGS_LIST,
  ...WUWA_THROUGH_LIST,
} as const;

const NO_DRAWS: DrawItem[] = [];

/**
 * The wuwa draws that are not one main draw per material: the outline hulls, the bangs passes
 * (WuwaBangsPasses) and the parts something shows through (WuwaThroughPasses). The hulls' pipeline is built here rather than through the semantic pipeline
 * key, which cannot express front-face culling; per material it binds the outline's own group 2
 * (WuwaMaterialBinder).
 */
export class WuwaForwardStage implements FamilyForwardStage {
  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.WEBGPU_CONTEXT) private accessor context!: WebGPUContext;
  @Inject(ServiceTokens.SHADER_MANAGER) private accessor shaderManager!: ShaderManager;
  @Inject(ServiceTokens.BIND_GROUP_MANAGER) private accessor bindGroupManager!: BindGroupManager;
  @Inject(ServiceTokens.MVP_UNIFORM_MANAGER) private accessor mvpUniformManager!: MVPUniformManager;
  @Inject(ServiceTokens.GEOMETRY_MANAGER) private accessor geometryManager!: GeometryManager;

  private readonly binder = new WuwaMaterialBinder();
  private readonly pipelines = new RenderPipelineCache(() => this.device);
  private readonly bangs: WuwaBangsPasses;
  private readonly through: WuwaThroughPasses;
  private readonly predraw: WuwaDepthPredraw;

  constructor(private readonly globals: ForwardStageGlobals) {
    this.bangs = new WuwaBangsPasses(globals, this.binder);
    this.through = new WuwaThroughPasses(globals, this.binder);
    this.predraw = new WuwaDepthPredraw(globals, this.binder);
  }

  async preload(draws: FamilyStageDraws): Promise<void> {
    await this.predraw.preload(draws.get(WUWA_STAGE_LIST.depthPredraw) ?? NO_DRAWS);
    await this.bangs.preload(draws);
    await this.through.preload(draws);
    const items = draws.get(WUWA_STAGE_LIST.outline) ?? NO_DRAWS;
    if (items.length === 0) return;
    for (const { renderable } of items) {
      this.geometryManager.drawGeometry(drawGeometryId(renderable), renderable.geometryData);
      this.binder.ensureOutlineBindGroup(renderable);
    }
    await this.pipelines.compile(this.outlinePipeline());
  }

  async prepare(draws: FamilyStageDraws): Promise<void> {
    await this.predraw.prepare(draws.get(WUWA_STAGE_LIST.depthPredraw) ?? NO_DRAWS);
    await this.bangs.prepare(draws);
    await this.through.prepare(draws);
    const items = draws.get(WUWA_STAGE_LIST.outline) ?? NO_DRAWS;
    const bound = new Map<string, GPUBindGroup>();
    for (const item of items) {
      const { renderable } = item;
      item.pipeline = this.pipelines.get(this.outlinePipeline());
      item.geometry = this.geometryManager.drawGeometry(
        drawGeometryId(renderable),
        renderable.geometryData,
      );
      let bindGroup = bound.get(renderable.materialKey);
      if (!bindGroup) {
        bindGroup = this.binder.ensureOutlineBindGroup(renderable);
        bound.set(renderable.materialKey, bindGroup);
      }
      item.bindGroup = bindGroup;
    }
  }

  encode(
    anchor: ForwardAnchor,
    renderPass: GPURenderPassEncoder,
    draws: FamilyStageDraws,
    frameData: FrameData,
  ): void {
    if (anchor === 'beforeOpaque') {
      this.predraw.encode(
        renderPass,
        draws.get(WUWA_STAGE_LIST.depthPredraw) ?? NO_DRAWS,
        frameData,
      );
    }
    if (anchor === 'afterTransparent') this.through.encode(renderPass, draws, frameData);
    if (anchor !== 'afterOpaque') return;
    this.bangs.encodeBeforeOutline(renderPass, draws, frameData);
    this.encodeOutline(renderPass, draws, frameData);
    this.bangs.encodeAfterOutline(renderPass, draws, frameData);
  }

  private encodeOutline(
    renderPass: GPURenderPassEncoder,
    draws: FamilyStageDraws,
    frameData: FrameData,
  ): void {
    encodeItems(renderPass, draws.get(WUWA_STAGE_LIST.outline) ?? NO_DRAWS, frameData, {
      mvpUniformManager: this.mvpUniformManager,
      frameBindGroup: this.globals.getFrameBindGroup(),
      stencilReference: WUWA_OUTSIDE_STAMP_REF,
      pipelineOf: (item) => item.pipeline!,
    });
  }

  private outlinePipeline(): RenderPipelineRequest {
    return {
      key: 'wuwa_outline',
      describe: () => {
        const module = this.shaderManager.getShaderModule(WUWA_OUTLINE_SHADER_ID);
        if (!module) throw new Error('Wuwa outline shader module not compiled');
        const timeLayout = this.bindGroupManager.getBindGroupLayout('timeBindGroupLayout');
        const mvpLayout = this.bindGroupManager.getBindGroupLayout('mvpBindGroupLayout');
        if (!timeLayout || !mvpLayout) {
          throw new Error('Time/MVP bind group layouts not found for the wuwa outline pipeline');
        }
        return {
          label: 'wuwa_outline_pipeline',
          layout: this.device.createPipelineLayout({
            label: 'wuwa_outline_pipeline_layout',
            bindGroupLayouts: [
              timeLayout,
              mvpLayout,
              wuwaOutlineBindGroupLayout(this.bindGroupManager),
              getOrCreateShadingFrameBindGroupLayout(this.bindGroupManager),
            ],
          }),
          vertex: { module, entryPoint: 'vs_main', buffers: [createGltfVertexBufferLayout()] },
          fragment: {
            module,
            entryPoint: 'fs_main',
            // Blended by the stroke's coverage: a sub-pixel stroke drawn one pixel wide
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
          // Inverted hull: only the extruded back faces show
          primitive: { topology: 'triangle-list', cullMode: 'front', frontFace: 'ccw' },
          depthStencil: {
            format: this.context.getDepthStencilFormat(),
            depthWriteEnabled: true,
            depthCompare: sceneDepthCompare('less-equal'),
            // Off the HET stamp: there the hair in front leaves no depth for a hull to hide behind
            ...wuwaOutsideStampStencil(),
          },
        };
      },
    };
  }
}
