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
import {
  WUWA_FACE_SHADOW_LAYOUT,
  WUWA_HAIR_THROUGH_VEIL,
  WUWA_STENCIL_FACE_SHADOW_BIT,
  WUWA_STENCIL_HET_BIT,
  WUWA_STENCIL_LAYOUT,
} from './material/bangs';
import type { WuwaMaterialDescriptor } from './material/descriptor';
import { WuwaMaterialBinder } from './binder';
import { encodeItems } from './encodeItems';
import {
  WUWA_STENCIL_TEXTURES,
  wuwaFaceShadowBindGroupLayout,
  wuwaStencilBindGroupLayout,
} from './bangsResources';
import { wuwaMaterialBindGroupLayout } from './resources';
import {
  WUWA_FACE_SHADOW_SHADER_ID,
  WUWA_FACE_SHADOWED_SHADER_ID,
  WUWA_STENCIL_SHADER_ID,
} from './shaderModules';

/** The stage lists of the bangs passes (MaterialDrawRoute.stageLists). */
export const WUWA_BANGS_LIST = {
  // Face and eye sections with a HET pass
  stencil: 'stencil',
  // Bangs sections with an FS pass
  faceShadow: 'faceShadow',
  // The faces of a character with an FS pass
  faceShadowed: 'faceShadowed',
  // Hair sections with a HETA pass: drawn here instead of in the opaque walk
  hairThrough: 'hairThrough',
} as const;

/**
 * How one draw of the bangs passes is made:
 * - `stamp`: HET, the face and eye regions set WUWA_STENCIL_HET_BIT where they are on top
 * - `faceShadowStamp`: FS, the shifted bangs set WUWA_STENCIL_FACE_SHADOW_BIT on what is under them
 * - `faceShadowed`: the face again, over that bit, shaded in shadow and laid over itself by the FS
 *   material's SolidShadowStrength
 * - `hair`: the hair's main draw, around the HET bit
 * - `veilDepth`, `veil`: the hair over the HET bit, its depth first, then blended by the HETA
 *   material's opacity at that depth, one layer only
 */
type BangsDraw = 'stamp' | 'faceShadowStamp' | 'faceShadowed' | 'hair' | 'veilDepth' | 'veil';

// The stamps write their bit with ref 0xff; the tests read one bit, against 0xff for set and 0
// for clear
const STAMP_REF = 0xff;
const CLEAR_REF = 0;

const NO_DRAWS: DrawItem[] = [];

function shaderOf(mode: BangsDraw, material: WuwaMaterialDescriptor): string {
  switch (mode) {
    case 'stamp':
      return WUWA_STENCIL_SHADER_ID;
    case 'faceShadowStamp':
      return WUWA_FACE_SHADOW_SHADER_ID;
    case 'faceShadowed':
      return WUWA_FACE_SHADOWED_SHADER_ID;
    default:
      return material.customShaderId;
  }
}

function stencilRefOf(mode: BangsDraw): number {
  return mode === 'stamp' || mode === 'faceShadowStamp' || mode === 'faceShadowed'
    ? STAMP_REF
    : CLEAR_REF;
}

function blendConstantOf(mode: BangsDraw, material: WuwaMaterialDescriptor): number | undefined {
  if (mode === 'faceShadowed') return material.bangs?.faceShadowStrength ?? 0;
  if (mode === 'veil') return material.bangs?.hairThrough?.opacity ?? 0;
  return undefined;
}

function stencilOf(mode: BangsDraw): Partial<GPUDepthStencilState> {
  const faces = (face: GPUStencilFaceState) => ({ stencilFront: face, stencilBack: face });
  switch (mode) {
    case 'stamp':
      return {
        ...faces({ compare: 'always', passOp: 'replace' }),
        stencilWriteMask: WUWA_STENCIL_HET_BIT,
      };
    case 'faceShadowStamp':
      return {
        ...faces({ compare: 'always', passOp: 'replace' }),
        stencilWriteMask: WUWA_STENCIL_FACE_SHADOW_BIT,
      };
    case 'faceShadowed':
      return {
        ...faces({ compare: 'equal' }),
        stencilReadMask: WUWA_STENCIL_FACE_SHADOW_BIT,
        stencilWriteMask: 0,
      };
    case 'hair':
      return {
        ...faces({ compare: 'equal' }),
        stencilReadMask: WUWA_STENCIL_HET_BIT,
        stencilWriteMask: 0,
      };
    case 'veilDepth':
    case 'veil':
      return {
        ...faces({ compare: 'not-equal' }),
        stencilReadMask: WUWA_STENCIL_HET_BIT,
        stencilWriteMask: 0,
      };
  }
}

/** The stencil state of a draw that keeps off the HET stamp (the outline hulls). */
export function wuwaOutsideStampStencil(): Partial<GPUDepthStencilState> {
  return stencilOf('hair');
}

/** The stencil reference wuwaOutsideStampStencil reads against. */
export const WUWA_OUTSIDE_STAMP_REF = CLEAR_REF;

/**
 * The bangs passes in a forward pass (kb wuwa design/render-pipeline/extra-passes.md §2–4, the
 * engine side ours). UE draws the HET stamp before the hair and the hair around it, into a
 * GBuffer; here, after the opaque walk, which holds the face and eyes but not the hair with a
 * HETA pass:
 *
 * 1. HET stamps the face and eye regions on top, tested against their own depth;
 * 2. FS stamps where the shifted bangs fall, and the face is shaded again in shadow over that
 *    stamp, laid over itself by SolidShadowStrength — the bangs drawn next cover their own share;
 * 3. the hair draws around the HET stamp (encodeBeforeOutline);
 * 4. after the outline hulls, which keep off the stamp too, the hair's nearest layer over the
 *    stamp is blended over the eyes and brows (encodeAfterOutline).
 *
 * Same vertex stages and material groups as the main draws; only stencil, blend and depth state
 * differ, which the semantic pipeline key cannot express, so the pipelines are the stage's own.
 */
export class WuwaBangsPasses {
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
    const compiling: Promise<unknown>[] = [];
    for (const [list, modes] of LIST_MODES) {
      for (const item of draws.get(list) ?? NO_DRAWS) {
        const { renderable } = item;
        const material = renderable.material as WuwaMaterialDescriptor;
        this.geometryManager.drawGeometry(drawGeometryId(renderable), renderable.geometryData);
        this.bindGroupOf(list, item);
        for (const mode of modes)
          compiling.push(this.pipelines.compile(this.request(mode, material)));
      }
    }
    await Promise.all(compiling);
  }

  async prepare(draws: FamilyStageDraws): Promise<void> {
    for (const [list] of LIST_MODES) {
      const bound = new Map<string, GPUBindGroup>();
      for (const item of draws.get(list) ?? NO_DRAWS) {
        const { renderable } = item;
        item.geometry = this.geometryManager.drawGeometry(
          drawGeometryId(renderable),
          renderable.geometryData,
        );
        let bindGroup = bound.get(renderable.materialKey);
        if (!bindGroup) {
          bindGroup = this.bindGroupOf(list, item);
          bound.set(renderable.materialKey, bindGroup);
        }
        item.bindGroup = bindGroup;
      }
    }
  }

  /** Steps 1–3: runs right after the opaque walk, ahead of the outline hulls. */
  encodeBeforeOutline(
    renderPass: GPURenderPassEncoder,
    draws: FamilyStageDraws,
    frameData: FrameData,
  ): void {
    this.encodeList(renderPass, draws.get(WUWA_BANGS_LIST.stencil), 'stamp', frameData);
    this.encodeList(
      renderPass,
      draws.get(WUWA_BANGS_LIST.faceShadow),
      'faceShadowStamp',
      frameData,
    );
    this.encodeList(renderPass, draws.get(WUWA_BANGS_LIST.faceShadowed), 'faceShadowed', frameData);
    this.encodeList(renderPass, draws.get(WUWA_BANGS_LIST.hairThrough), 'hair', frameData);
  }

  /** Step 4: runs after the outline hulls. */
  encodeAfterOutline(
    renderPass: GPURenderPassEncoder,
    draws: FamilyStageDraws,
    frameData: FrameData,
  ): void {
    if (WUWA_HAIR_THROUGH_VEIL <= 0) return;
    const hair = draws.get(WUWA_BANGS_LIST.hairThrough);
    this.encodeList(renderPass, hair, 'veilDepth', frameData);
    this.encodeList(renderPass, hair, 'veil', frameData);
  }

  private bindGroupOf(list: string, item: DrawItem): GPUBindGroup {
    const { renderable } = item;
    const bangs = (renderable.material as WuwaMaterialDescriptor).bangs;
    switch (list) {
      case WUWA_BANGS_LIST.stencil:
        return this.binder.ensurePassBindGroup(renderable, {
          name: 'stencil',
          layout: wuwaStencilBindGroupLayout(this.bindGroupManager),
          params: WUWA_STENCIL_LAYOUT,
          values: bangs?.stencil?.params ?? {},
          textures: WUWA_STENCIL_TEXTURES,
        });
      case WUWA_BANGS_LIST.faceShadow:
        return this.binder.ensurePassBindGroup(renderable, {
          name: 'faceShadow',
          layout: wuwaFaceShadowBindGroupLayout(this.bindGroupManager),
          params: WUWA_FACE_SHADOW_LAYOUT,
          values: bangs?.faceShadow?.params ?? {},
          textures: [],
        });
      default:
        return this.binder.ensureMaterialBindGroup(renderable);
    }
  }

  private encodeList(
    renderPass: GPURenderPassEncoder,
    items: DrawItem[] | undefined,
    mode: BangsDraw,
    frameData: FrameData,
  ): void {
    if (!items) return;
    let boundBlend: number | undefined;
    encodeItems(renderPass, items, frameData, {
      mvpUniformManager: this.mvpUniformManager,
      frameBindGroup: this.globals.getFrameBindGroup(),
      stencilReference: stencilRefOf(mode),
      pipelineOf: ({ renderable }) =>
        this.pipelines.get(this.request(mode, renderable.material as WuwaMaterialDescriptor)),
      beforeDraw: ({ renderable }) => {
        const blend = blendConstantOf(mode, renderable.material as WuwaMaterialDescriptor);
        if (blend === undefined || blend === boundBlend) return;
        renderPass.setBlendConstant([blend, blend, blend, blend]);
        boundBlend = blend;
      },
    });
  }

  private request(mode: BangsDraw, material: WuwaMaterialDescriptor): RenderPipelineRequest {
    const shaderId = shaderOf(mode, material);
    const cullMode: GPUCullMode = material.doubleSided ? 'none' : 'back';
    const key = `wuwa_bangs:${mode}:${shaderId}:${cullMode}`;
    return {
      key,
      describe: () => {
        const module = this.shaderManager.getShaderModule(shaderId);
        if (!module) throw new Error(`Wuwa shader module ${shaderId} not compiled`);
        const timeLayout = this.bindGroupManager.getBindGroupLayout('timeBindGroupLayout');
        const mvpLayout = this.bindGroupManager.getBindGroupLayout('mvpBindGroupLayout');
        if (!timeLayout || !mvpLayout) {
          throw new Error('Time/MVP bind group layouts not found for the wuwa bangs pipelines');
        }
        const materialLayout =
          mode === 'stamp'
            ? wuwaStencilBindGroupLayout(this.bindGroupManager)
            : mode === 'faceShadowStamp'
              ? wuwaFaceShadowBindGroupLayout(this.bindGroupManager)
              : wuwaMaterialBindGroupLayout(this.bindGroupManager);
        const format = this.context.getSceneColorFormat();
        const target: GPUColorTargetState =
          mode === 'faceShadowed' || mode === 'veil'
            ? {
                format,
                blend: {
                  color: { srcFactor: 'constant', dstFactor: 'one-minus-constant' },
                  alpha: { srcFactor: 'zero', dstFactor: 'one' },
                },
              }
            : { format, writeMask: mode === 'hair' ? GPUColorWrite.ALL : 0 };
        const depthWrite = mode === 'hair' || mode === 'veilDepth';
        const depthCompare: GPUCompareFunction =
          mode === 'veil'
            ? 'equal'
            : mode === 'stamp' || mode === 'faceShadowed'
              ? 'less-equal'
              : 'less';
        return {
          label: `wuwa_bangs_pipeline:${key}`,
          layout: this.device.createPipelineLayout({
            label: `wuwa_bangs_pipeline_layout:${mode}`,
            bindGroupLayouts: [
              timeLayout,
              mvpLayout,
              materialLayout,
              getOrCreateShadingFrameBindGroupLayout(this.bindGroupManager),
            ],
          }),
          vertex: { module, entryPoint: 'vs_main', buffers: [createGltfVertexBufferLayout()] },
          fragment: { module, entryPoint: 'fs_main', targets: [target] },
          primitive: { topology: 'triangle-list', cullMode, frontFace: 'ccw' },
          depthStencil: {
            format: this.context.getDepthStencilFormat(),
            depthWriteEnabled: depthWrite,
            depthCompare: sceneDepthCompare(depthCompare),
            ...stencilOf(mode),
          },
        };
      },
    };
  }
}

// Which draws each list makes
const LIST_MODES: ReadonlyMap<string, readonly BangsDraw[]> = new Map([
  [WUWA_BANGS_LIST.stencil, ['stamp']],
  [WUWA_BANGS_LIST.faceShadow, ['faceShadowStamp']],
  [WUWA_BANGS_LIST.faceShadowed, ['faceShadowed']],
  [WUWA_BANGS_LIST.hairThrough, ['hair', 'veilDepth', 'veil']],
]);
