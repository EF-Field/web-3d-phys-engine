import type { MaterialPipelineFacts } from '@renderer/material/types';
import { BindGroupManager } from '@renderer/webGPU/core/BindGroupManager';
import { Inject, ServiceTokens } from '@renderer/webGPU/core/decorators';
import type { MaterialSource } from '@renderer/webGPU/core/MaterialBinder';
import type {
  FamilyDepthHooks,
  ForwardStageGlobals,
  MaterialDrawRoute,
  MaterialFamily,
} from '@renderer/webGPU/core/materialFamily';
import type { MaterialDepthFacts } from '@renderer/webGPU/core/pipeline/types';
import type { ShaderModule } from '@renderer/webGPU/core/shaders/types/shader';
import { WuwaMaterialBinder } from './binder';
import type { WuwaMaterialDescriptor } from './material/descriptor';
import { WUWA_DEFAULT_TEXTURES, wuwaMaterialBindGroupLayout } from './resources';
import { createWuwaRenderSettings, type WuwaRenderSettings } from './settings';
import { isWuwaShaderId, wuwaShaderModules } from './shaderModules';
import { wuwaShaderFragment } from './shaders/fragments';
import { WUWA_STAGE_LIST, WuwaForwardStage } from './WuwaForwardStage';

// Whether a part's main draw is the opaque walk's. A hair with a HETA pass draws in the stage
// instead, around the HET stamp (WuwaBangsPasses); glass and the translucent materials blend.
function walksOpaque(material: WuwaMaterialDescriptor): boolean {
  return (
    !material.hidden &&
    material.alphaMode !== 'blend' &&
    material.through !== 'translucent' &&
    !material.bangs?.hairThrough
  );
}

/** The WuwaMaterial family (MSM_ToonCommon / Hair / Face and the eye), as the renderer draws it. */
export class WuwaMaterialFamily implements MaterialFamily {
  readonly materialType = 'wuwa';
  readonly defaultTextures = WUWA_DEFAULT_TEXTURES;

  private readonly binder: WuwaMaterialBinder;

  constructor(readonly settings: WuwaRenderSettings) {
    this.binder = new WuwaMaterialBinder(settings);
  }

  @Inject(ServiceTokens.BIND_GROUP_MANAGER) private accessor bindGroupManager!: BindGroupManager;

  ownsShaderId(id: string): boolean {
    return isWuwaShaderId(id);
  }

  shaderModules(): ShaderModule[] {
    return wuwaShaderModules();
  }

  deriveShaderModule(): ShaderModule | undefined {
    return undefined;
  }

  shaderFragment(path: string, lookup: (path: string) => string | undefined): string | undefined {
    return wuwaShaderFragment(path, lookup);
  }

  // The opaque and alpha-tested main passes write depth; the glass, blended over what is behind
  // it, tests against it only. The stencil passes (HET, HETA_, FS_) are the forward stage's
  // (WuwaBangsPasses). A pre-drawn part's main draw writes none, its pre-draw already did, and
  // tests Equal against the depth that left (WuwaDepthPredraw).
  pipelineFacts(facts: MaterialPipelineFacts): MaterialDepthFacts {
    const predrawn = this.predrawn(facts as WuwaMaterialDescriptor);
    return {
      depthWrite: facts.alphaMode !== 'blend' && !predrawn,
      depthCompare: predrawn ? 'equal' : 'less',
      stencil: 'none',
    };
  }

  // Whether WuwaDepthPredraw lays this part's depth ahead of its main draw: the parts of the
  // opaque walk. The draw route and the main draw's depth state both follow it: an Equal main
  // draw without its pre-draw would vanish.
  private predrawn(material: WuwaMaterialDescriptor): boolean {
    return this.settings.depthPrepass && walksOpaque(material);
  }

  stencilState(): Partial<GPUDepthStencilState> {
    return {};
  }

  materialLayout(): GPUBindGroupLayout {
    return wuwaMaterialBindGroupLayout(this.bindGroupManager);
  }

  bindMaterial(source: MaterialSource): GPUBindGroup {
    return this.binder.ensureMaterialBindGroup(source);
  }

  route(descriptor: MaterialPipelineFacts): MaterialDrawRoute {
    const material = descriptor as WuwaMaterialDescriptor;
    if (material.hidden) return {};
    const { bangs } = material;
    const stageLists: string[] = [];
    const blend = material.alphaMode === 'blend';
    // A glass's hull would show through the whole of it: the glass lays no depth over the hull's
    // back faces
    if (material.outline && !blend) stageLists.push(WUWA_STAGE_LIST.outline);
    if (bangs?.stencil) stageLists.push(WUWA_STAGE_LIST.stencil);
    if (bangs?.faceShadow) stageLists.push(WUWA_STAGE_LIST.faceShadow);
    if (bangs?.faceShadowStrength !== undefined) stageLists.push(WUWA_STAGE_LIST.faceShadowed);
    if (bangs?.hairThrough) stageLists.push(WUWA_STAGE_LIST.hairThrough);
    if (material.through) stageLists.push(WUWA_STAGE_LIST[material.through]);
    if (material.through === 'translucent') return { stageLists };
    if (blend) return { walk: 'transparent', stageLists };
    if (!walksOpaque(material)) return { stageLists };
    if (this.predrawn(material)) stageLists.push(WUWA_STAGE_LIST.depthPredraw);
    return { walk: 'opaque', stageLists };
  }

  createForwardStage(globals: ForwardStageGlobals): WuwaForwardStage {
    return new WuwaForwardStage(globals, this.binder);
  }

  readonly depth: FamilyDepthHooks = {
    // The glass lays no depth: what is behind it still draws, and shows through
    inDepthPrepass: (material) => {
      const wuwa = material as WuwaMaterialDescriptor;
      return !wuwa.hidden && wuwa.alphaMode !== 'blend';
    },
    castsCharacterShadow: (material) => {
      const wuwa = material as WuwaMaterialDescriptor;
      const solid = wuwa.alphaMode !== 'blend' || wuwa.through === 'translucent';
      return !wuwa.hidden && wuwa.castShadow && solid;
    },
    // No cutout: an alpha-tested part casts as a solid (its MainTex alpha and clip threshold are
    // not taken to the shadow pass's cutout group). No clip: no material dissolves.
  };
}

/** The wuwa material family, registered by the stage that boots the renderer. */
export function createWuwaMaterialFamily(
  settings: WuwaRenderSettings = createWuwaRenderSettings(),
): MaterialFamily {
  return new WuwaMaterialFamily(settings);
}
