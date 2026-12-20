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
import { wuwaMaterialBindGroupLayout } from './resources';
import { createWuwaRenderSettings, type WuwaRenderSettings } from './settings';
import { isWuwaShaderId, wuwaShaderModules } from './shaderModules';
import { wuwaShaderFragment } from './shaders/fragments';
import { WUWA_STAGE_LIST, WuwaForwardStage } from './WuwaForwardStage';

// The family draws no particles and clips no depth: those hooks are never reached for its
// materials, so reaching one is a wiring error.

// The depth passes compile their dissolve entries into every family's module, clipping or not:
// a clip that keeps every pixel stands in, and no pipeline of the family's ever uses it
const KEEP_ALL_CLIP_WGSL = `
struct DepthClipVertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) texcoord_0: vec2<f32>,
    @location(1) texcoord_1: vec2<f32>,
    @location(2) world_position: vec3<f32>,
}

fn depth_clip(input: DepthClipVertexOutput, view_matrix: mat4x4<f32>, object_position: vec3<f32>) {}
`;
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

function unsupported(what: string): never {
  throw new Error(`[wuwa] the material family has no ${what}`);
}

/** The WuwaMaterial family (MSM_ToonCommon / Hair / Face and the eye), as the renderer draws it. */
export class WuwaMaterialFamily implements MaterialFamily {
  readonly materialType = 'wuwa';

  private readonly binder = new WuwaMaterialBinder();

  constructor(readonly settings: WuwaRenderSettings) {}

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

  particleShaderId(): string {
    return unsupported('particle shader');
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
    return new WuwaForwardStage(globals);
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
    // An alpha-tested part casts as a solid: the cutout pass binds the renderer's own layout,
    // which the family's group 2 does not follow
    shadowCutout: () => false,
    bindShadowCutout: () => unsupported('shadow cutout'),
    clips: () => false,
    clipWgsl: () => KEEP_ALL_CLIP_WGSL,
    clipLayout: () => unsupported('depth clip'),
    bindClip: () => unsupported('depth clip'),
  };
}

/** The wuwa material family, registered by the stage that boots the renderer. */
export function createWuwaMaterialFamily(
  settings: WuwaRenderSettings = createWuwaRenderSettings(),
): MaterialFamily {
  return new WuwaMaterialFamily(settings);
}
