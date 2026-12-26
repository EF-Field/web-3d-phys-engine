import { FrameData } from '@renderer/frame/types';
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
import {
  RenderPipelineCache,
  type RenderPipelineRequest,
} from '@renderer/webGPU/core/pipeline/PipelineCache';
import { describeHullPipeline } from '@renderer/webGPU/core/pipeline/hullPipeline';
import { ShaderManager } from '@renderer/webGPU/core/shaders/ShaderManager';
import type { DrawItem } from '@renderer/webGPU/renderer/frame/DrawListBuilder';
import type { WuwaMaterialBinder } from './binder';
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
  @Inject(ServiceTokens.SHADER_MANAGER) private accessor shaderManager!: ShaderManager;
  @Inject(ServiceTokens.BIND_GROUP_MANAGER) private accessor bindGroupManager!: BindGroupManager;
  @Inject(ServiceTokens.GEOMETRY_MANAGER) private accessor geometryManager!: GeometryManager;

  private readonly pipelines = new RenderPipelineCache(() => this.device);
  private readonly bangs: WuwaBangsPasses;
  private readonly through: WuwaThroughPasses;
  private readonly predraw: WuwaDepthPredraw;

  constructor(
    private readonly globals: ForwardStageGlobals,
    private readonly binder: WuwaMaterialBinder,
  ) {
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
    this.globals.encodeItems(
      renderPass,
      draws.get(WUWA_STAGE_LIST.outline) ?? NO_DRAWS,
      frameData,
      {
        stencilReference: WUWA_OUTSIDE_STAMP_REF,
      },
    );
  }

  private outlinePipeline(): RenderPipelineRequest {
    return {
      key: 'wuwa_outline',
      describe: () => {
        const module = this.shaderManager.getShaderModule(WUWA_OUTLINE_SHADER_ID);
        if (!module) throw new Error('Wuwa outline shader module not compiled');
        // The stroke writes alpha 1 (wuwa_outline.wgsl), so the hull's blend leaves it opaque
        return describeHullPipeline(
          {
            label: 'wuwa_outline_pipeline',
            layoutLabel: 'wuwa_outline_pipeline_layout',
            module,
            group2: wuwaOutlineBindGroupLayout(this.bindGroupManager),
            depthCompare: 'less-equal',
            // Off the HET stamp: there the hair in front leaves no depth for a hull to hide behind
            stencil: wuwaOutsideStampStencil(),
          },
          this.globals,
        );
      },
    };
  }
}
