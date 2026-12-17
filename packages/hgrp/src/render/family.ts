import type { RenderMaterialOverride } from '@renderer/frame/types';
import {
  HGRP_STENCIL_EYE_BIT,
  HGRP_TRANSPARENT_DEPTH_ONLY_SHADER_ID,
  hgrpApplyMaterialOverride,
  hgrpDepthPrepass,
  hgrpDepthWriteProperty,
  hgrpDrawListGateOn,
  hgrpCastsCharacterShadow,
  hgrpFixedDepthCompare,
  hgrpFurPrepass,
  hgrpFurShells,
  hgrpHairYieldsWhole,
  type HGRPMaterialDescriptor,
  hgrpParticleShaderForId,
  hgrpParticleShaderId,
  hgrpPermutationEnables,
  hgrpPermutationShaderId,
  hgrpRenderPhase,
  type HGRPStencilRole,
  hgrpStencilRef,
  hgrpStencilRole,
  isHGRPShaderId,
} from './material';
import type { MaterialPipelineFacts } from '@renderer/material/types';
import { BindGroupManager } from '@renderer/webGPU/core/BindGroupManager';
import { getOrCreateHGRPDissolveClipBindGroupLayout } from './HGRPDissolveResources';
import { hgrpDissolveClipWgsl } from './dissolveClip';
import { hgrpShaderFragment } from './shaders/fragments';
import { Inject, ServiceTokens } from '@renderer/webGPU/core/decorators';
import { getOrCreateHGRPMaterialBindGroupLayout, hgrpStencilState } from './HGRPMaterialResources';
import type { MaterialSource } from '@renderer/webGPU/core/MaterialBinder';
import type {
  FamilyDepthHooks,
  FamilyLightHooks,
  ForwardStageGlobals,
  MaterialDrawRoute,
  MaterialFamily,
} from '@renderer/webGPU/core/materialFamily';
import {
  type MaterialDepthFacts,
  materialFloat,
  unityCompareFunction,
} from '@renderer/webGPU/core/pipeline/types';
import type { ShaderModule } from '@renderer/webGPU/core/shaders/types/shader';
import { createHGRPRenderSettings, type HGRPRenderSettings } from './settings';
import { hgrpLightHooks } from './lights';
import { HGRP_STAGE_LIST, HGRPForwardStage } from './HGRPForwardStage';
import { HGRPMaterialBinder } from './HGRPMaterialBinder';
import {
  deriveHGRPShaderModule,
  hgrpPassShaderId,
  hgrpPermutationOfShader,
  hgrpShaderModules,
} from './shaderModules';

/** The HGRP material family, as the renderer draws it. */
export class HGRPMaterialFamily implements MaterialFamily {
  readonly materialType = 'hgrp';

  readonly lights: FamilyLightHooks;

  constructor(readonly settings: HGRPRenderSettings) {
    this.lights = hgrpLightHooks(settings.lights);
  }

  private readonly binder = new HGRPMaterialBinder();

  @Inject(ServiceTokens.BIND_GROUP_MANAGER) private accessor bindGroupManager!: BindGroupManager;

  ownsShaderId(id: string): boolean {
    return isHGRPShaderId(id);
  }

  shaderModules(): ShaderModule[] {
    return hgrpShaderModules();
  }

  deriveShaderModule(id: string): ShaderModule | undefined {
    return deriveHGRPShaderModule(id);
  }

  shaderFragment(path: string, lookup: (path: string) => string | undefined): string | undefined {
    return hgrpShaderFragment(path, lookup);
  }

  // Depth write: opaque materials write; blend materials that still write depth carry the
  // material's own ZWrite state (_ZWrite, the value the authored forward pass binds — its
  // inspector toggle _TransparentDepthWrite usually sets it, but the fur shells override it);
  // a pre-drawn material's main draw writes none, its pre-draw already did (predrawn).
  // Depth test: a blend material's is its own ZTest state (_ZTest, a Unity CompareFunction): the
  // asset set's transparent materials carry LessEqual, which the fur shells need — pushed in clip
  // xy only, they sit at the root surface's depth and pass over one another by draw order.
  // A pre-drawn opaque material tests Equal against the depth its pre-draw left in the forward
  // pass's own buffer (HGRPDepthPrepassStage); the others keep 'less'. The separate DepthPrepass,
  // whose depth the rim samples, takes no part in this.
  pipelineFacts(facts: MaterialPipelineFacts): MaterialDepthFacts {
    const material = facts as HGRPMaterialDescriptor;
    if (material.colorWrite === false) {
      // HGRP/Effect/VFXTransparentDepthOnly always writes depth with ZTest LEqual regardless of
      // its serialized _ZWrite property.
      return {
        depthWrite: true,
        depthCompare: 'less-equal',
        stencil: 'none',
      };
    }
    const blend = material.alphaMode === 'blend';
    const predrawn = this.predrawn(material);
    return {
      depthWrite: blend
        ? materialFloat(material, hgrpDepthWriteProperty(material.variant)) === 1
        : !predrawn,
      depthCompare:
        hgrpFixedDepthCompare(material.variant) ??
        (blend
          ? unityCompareFunction(materialFloat(material, '_ZTest'))
          : predrawn
            ? 'equal'
            : 'less'),
      stencil: hgrpStencilRole(material),
      shaderId:
        this.settings.furVertexLighting && hgrpFurShells(material)
          ? hgrpPassShaderId('furShells', material.permutation)
          : undefined,
    };
  }

  // Whether HGRPDepthPrepassStage lays this material's depth ahead of its main draw. The draw
  // route and the main draw's depth state both follow it: an Equal main draw without its
  // pre-draw would vanish.
  private predrawn(material: HGRPMaterialDescriptor): boolean {
    return hgrpFurPrepass(material) || (this.settings.depthPrepass && hgrpDepthPrepass(material));
  }

  stencilState(stencil: string): Partial<GPUDepthStencilState> {
    return hgrpStencilState(stencil as HGRPStencilRole);
  }

  // A particle shader id names the permutation it was derived from, so both kinds of id resolve
  // to the material's own group 2
  materialLayout(shaderId: string): GPUBindGroupLayout {
    if (shaderId === HGRP_TRANSPARENT_DEPTH_ONLY_SHADER_ID) {
      return getOrCreateHGRPMaterialBindGroupLayout(this.bindGroupManager, {
        variant: 'VFXFakeVolumeFog',
        enabled: [],
      });
    }
    return getOrCreateHGRPMaterialBindGroupLayout(
      this.bindGroupManager,
      hgrpParticleShaderForId(shaderId)?.permutation ?? hgrpPermutationOfShader(shaderId),
    );
  }

  bindMaterial(source: MaterialSource): GPUBindGroup {
    return this.binder.ensureMaterialBindGroup(source);
  }

  particleShaderId(material: MaterialPipelineFacts, streams: readonly string[]): string {
    return hgrpParticleShaderId(
      hgrpPermutationShaderId((material as HGRPMaterialDescriptor).permutation),
      streams,
    );
  }

  route(descriptor: MaterialPipelineFacts): MaterialDrawRoute {
    const material = descriptor as HGRPMaterialDescriptor;
    // An optional material layer this character has not unlocked (HGRPCharacterFlags) draws
    // nowhere at all; nor do the OverlayShadow shells (hair shadow on the forehead, eye-white
    // shadow under the lid) while the debug view hides them.
    if (
      material.enabled === false ||
      (this.settings.hideShadowShells && material.variant === 'CharacterNPR_OverlayShadow')
    ) {
      return {};
    }

    const isBlend = material.alphaMode === 'blend';
    const stageLists: string[] = [];
    // The outline gate decides whether a material outlines at all — read through the contract,
    // which knows which variants' shaders have the pass (an effect material keeps the property
    // without the pass). Which of the two hull lists it joins is a separate question about
    // depth availability, not about outlining. Gating this on the opaque branch silently
    // dropped every blend material's outline.
    if (hgrpDrawListGateOn(material, 'outline')) {
      stageLists.push(isBlend ? HGRP_STAGE_LIST.transparentOutline : HGRP_STAGE_LIST.outline);
    }
    const role = hgrpStencilRole(material);
    const stencilRef = role !== 'none' ? hgrpStencilRef(material) : undefined;
    const sortPriority = material.floats._TransparentSortPriority ?? 0;

    const phase = hgrpRenderPhase(material);
    if (isBlend || phase !== 'main') {
      return {
        walk: phase === 'main' ? 'transparent' : phase,
        stencilRef,
        sortPriority,
        stageLists,
      };
    }

    if (hgrpPermutationEnables(material.permutation, 'browThrough')) {
      stageLists.push(HGRP_STAGE_LIST.hairUnderBrow);
    }
    if (hgrpHairYieldsWhole(material)) {
      return { stageLists };
    }
    if (this.predrawn(material)) {
      stageLists.push(HGRP_STAGE_LIST.depthPrepass);
    }
    // The stencil choreography (hgrpStencilRole, in PreGBuffer order): the eye group stamps
    // first, so that everything else restamps its own pixels wherever it is in front of a
    // brow; the under-brow hair strands, which skip every pixel still carrying the eye bit, are
    // a stage list drawn after the walk.
    const eyeStamp = role === 'stamp' && (stencilRef! & HGRP_STENCIL_EYE_BIT) !== 0;
    return { walk: 'opaque', stencilRef, opaqueRank: eyeStamp ? -1 : 0, sortPriority, stageLists };
  }

  createForwardStage(globals: ForwardStageGlobals): HGRPForwardStage {
    return new HGRPForwardStage(globals, this.settings);
  }

  readonly depth: FamilyDepthHooks = {
    // The character draws its opaque and alpha-tested depth for the screen-space depth rim
    inDepthPrepass: (material) => material.alphaMode !== 'blend',
    // Which materials occlude is the contract's call
    castsCharacterShadow: (material) =>
      hgrpCastsCharacterShadow(material as HGRPMaterialDescriptor),
    // Alpha-tested materials cast through the cutout pipeline (render/material hgrpShadowCutout)
    shadowCutout: (material) => material.alphaMode === 'mask',
    bindShadowCutout: (source) => this.binder.ensureShadowCutoutBindGroup(source),
    // The character dissolve clips the depth as it clips the color (render/material
    // characterDissolve)
    clips: (material) =>
      hgrpPermutationEnables((material as HGRPMaterialDescriptor).permutation, 'characterDissolve'),
    clipWgsl: () => hgrpDissolveClipWgsl(),
    clipLayout: () => getOrCreateHGRPDissolveClipBindGroupLayout(this.bindGroupManager),
    bindClip: (source) => this.binder.ensureDissolveClipBindGroup(source),
  };

  applyOverride(
    base: HGRPMaterialDescriptor,
    override: RenderMaterialOverride,
    materialKey: string,
    textureAssetId: (url: string) => string | undefined,
    report: (id: string, message: string) => void,
  ): HGRPMaterialDescriptor {
    const { material, unknown, dropped } = hgrpApplyMaterialOverride(
      base,
      override,
      materialKey,
      textureAssetId,
    );
    for (const name of unknown) {
      report(
        `${base.variant}:${name}`,
        `[EntityVfx] ${base.variant} does not read ${name} (set by an entity VFX override)`,
      );
    }
    for (const entry of dropped) {
      report(
        `${base.materialKey}:${entry.subsystem}`,
        `[EntityVfx] ${base.materialName}: ${entry.subsystem} switched on without ${entry.missing.join('/')}, left off`,
      );
    }
    return material;
  }
}

/** The HGRP material family, as the renderer draws it, dialled by its settings. */
export function createHGRPMaterialFamily(
  settings: HGRPRenderSettings = createHGRPRenderSettings(),
): MaterialFamily {
  return new HGRPMaterialFamily(settings);
}
