import { FrameData } from '@renderer/frame/types';
import { sceneDepthCompare } from '@renderer/frame/sceneDepth';
import { BindGroupManager } from '@renderer/webGPU/core/BindGroupManager';
import { Inject, ServiceTokens } from '@renderer/webGPU/core/decorators';
import { drawGeometryId } from '@renderer/webGPU/core/drawOwnership';
import { GeometryManager } from '@renderer/webGPU/core/GeometryManager';
import type { FamilyStageDraws, ForwardStageGlobals } from '@renderer/webGPU/core/materialFamily';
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

/** The stage lists of the parts something shows through (MaterialDrawRoute.stageLists). */
export const WUWA_THROUGH_LIST = {
  // Sheer cloth, over its opaque texels of the opaque walk
  sheer: 'sheer',
  // M_CharV2_Com's translucent materials, drawn here alone
  translucent: 'translucent',
} as const;

/**
 * One draw of a part: the depth of its nearest layer; the tint its glass lays on what is behind;
 * the surface at that depth, blended over it. One layer only, so a part's own folds do not stack.
 */
type ThroughDraw = 'depth' | 'tint' | 'surface';

// WUWA_THROUGH_STEP of shaders/lighting/wuwa_through.wgsl
const STEP: Record<ThroughDraw, number> = { depth: 1, tint: 2, surface: 3 };

// The glass first: cloth worn over it then blends over it, cloth behind it is covered by its depth
const LISTS: readonly (readonly [string, readonly ThroughDraw[]])[] = [
  [WUWA_THROUGH_LIST.translucent, ['depth', 'tint', 'surface']],
  [WUWA_THROUGH_LIST.sheer, ['depth', 'surface']],
];

const NO_DRAWS: DrawItem[] = [];

function targetOf(draw: ThroughDraw, format: GPUTextureFormat): GPUColorTargetState {
  if (draw === 'depth') return { format, writeMask: 0 };
  return {
    format,
    blend:
      draw === 'tint'
        ? {
            color: { srcFactor: 'zero', dstFactor: 'src' },
            alpha: { srcFactor: 'zero', dstFactor: 'one' },
          }
        : {
            color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
          },
  };
}

/**
 * Draws the parts something shows through, after the transparent walk: the sky and everything
 * opaque are behind them by then. Each is the main draw's shader at another step
 * (WUWA_THROUGH_STEP), with blend and depth state the semantic pipeline key cannot express.
 */
export class WuwaThroughPasses {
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

  async preload(draws: FamilyStageDraws): Promise<void> {
    await this.prepare(draws);
    await Promise.all(
      LISTS.flatMap(([list, steps]) =>
        (draws.get(list) ?? NO_DRAWS).flatMap((item) =>
          steps.map((step) => this.pipelines.compile(this.request(step, item))),
        ),
      ),
    );
  }

  async prepare(draws: FamilyStageDraws): Promise<void> {
    for (const [list] of LISTS) {
      for (const item of draws.get(list) ?? NO_DRAWS) {
        const { renderable } = item;
        item.geometry = this.geometryManager.drawGeometry(
          drawGeometryId(renderable),
          renderable.geometryData,
        );
        item.bindGroup = this.binder.ensureMaterialBindGroup(renderable);
      }
    }
  }

  encode(renderPass: GPURenderPassEncoder, draws: FamilyStageDraws, frameData: FrameData): void {
    for (const [list, steps] of LISTS) {
      for (const item of draws.get(list) ?? NO_DRAWS) {
        for (const step of steps) {
          encodeItems(renderPass, [item], frameData, {
            mvpUniformManager: this.mvpUniformManager,
            frameBindGroup: this.globals.getFrameBindGroup(),
            stencilReference: 0,
            pipelineOf: () => this.pipelines.get(this.request(step, item)),
          });
        }
      }
    }
  }

  private request(draw: ThroughDraw, { renderable }: DrawItem): RenderPipelineRequest {
    const material = renderable.material as WuwaMaterialDescriptor;
    const shaderId = material.customShaderId;
    const cullMode: GPUCullMode = material.doubleSided ? 'none' : 'back';
    const key = `wuwa_through:${draw}:${shaderId}:${cullMode}`;
    return {
      key,
      describe: () => {
        const module = this.shaderManager.getShaderModule(shaderId);
        if (!module) throw new Error(`Wuwa shader module ${shaderId} not compiled`);
        const timeLayout = this.bindGroupManager.getBindGroupLayout('timeBindGroupLayout');
        const mvpLayout = this.bindGroupManager.getBindGroupLayout('mvpBindGroupLayout');
        if (!timeLayout || !mvpLayout) {
          throw new Error('Time/MVP bind group layouts not found for the wuwa through pipelines');
        }
        return {
          label: `wuwa_through_pipeline:${key}`,
          layout: this.device.createPipelineLayout({
            label: 'wuwa_through_pipeline_layout',
            bindGroupLayouts: [
              timeLayout,
              mvpLayout,
              wuwaMaterialBindGroupLayout(this.bindGroupManager),
              getOrCreateShadingFrameBindGroupLayout(this.bindGroupManager),
            ],
          }),
          vertex: { module, entryPoint: 'vs_main', buffers: [createGltfVertexBufferLayout()] },
          fragment: {
            module,
            entryPoint: 'fs_main',
            constants: { WUWA_THROUGH_STEP: STEP[draw] },
            targets: [targetOf(draw, this.context.getSceneColorFormat())],
          },
          primitive: { topology: 'triangle-list', cullMode, frontFace: 'ccw' },
          depthStencil: {
            format: this.context.getDepthStencilFormat(),
            depthWriteEnabled: draw === 'depth',
            // The surface lies on the depth just laid, or on the opaque walk's own texels
            depthCompare: draw === 'depth' ? sceneDepthCompare('less') : 'equal',
          },
        };
      },
    };
  }
}
