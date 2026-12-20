import type { AlphaMode, FamilyMaterialBase } from '@renderer/material/types';
import type { UnitySamplerState } from '@renderer/webGPU/core/TextureManager';
import type { WuwaPreset, WuwaPresetMaterial } from '../../formats/preset';
import {
  WUWA_MATERIAL_PARAMS,
  WUWA_OUTLINE_PARAMS,
  type WuwaParamValues,
  wuwaParamValues,
} from './params';
import {
  WUWA_HET_TEXTURE_SLOT,
  type WuwaBangs,
  wuwaBangs,
  wuwaBangsTextures,
  wuwaStencilMask,
} from './bangs';
import { wuwaBaseVariant, wuwaHiddenAtRest, wuwaTextureParameter } from './bases';
import { wuwaLayerParams } from './layers';

/**
 * The family's shaders, one per way a character part is shaded (WuwaShaderVariant):
 * MSM_ToonCommon cloth and body (M_CharV2_Com's on a variant of its own: its maps mean other
 * things and its PBR is a per-region table), MSM_ToonHair, MSM_ToonFace with the SDF face shadow, the
 * eye (M_Char_Eye) and translucent glass (bases.ts).
 */
export const WUWA_SHADER_VARIANTS = [
  'common',
  'common_v2',
  'hair',
  'hair_v2',
  'face',
  'eye',
  'glass',
] as const;
export type WuwaShaderVariant = (typeof WUWA_SHADER_VARIANTS)[number];

/** The texture slots of the main pass's group 2, by the UE texture parameter they bind. */
export const WUWA_TEXTURE_SLOTS = {
  main_tex: 'MainTex',
  mask_tex: 'MaskTex',
  normal_tex: 'Normal_Roughness_Metallic',
  ramp_tex: 'Ramp',
  height_light_tex: 'HeightLightMap',
  // The _ID map: y weighs the ramp into the shadow and lit colors of cloth and face
  type_mask_tex: 'TypeMask',
  // The PBR block's matcap: four grey levels by roughness in r, g, b, a
  matcap_tex: 'MatCapTex',
  // Fur cards' strand mask, on UV2 (UseFurry)
  fur_tex: 'Fur_Tex',
  // M_CharV2_Com's _RGID: x x 255 holds the texel's region in the low nibble, a second one high
  region_tex: 'RegionIDTex',
  // The sparkle's and the starry sky's noise or the fur relief's flow map, bound where a material
  // draws one (layers.ts)
  sparkle_tex: 'CommonNoiseMap',
} as const;
export type WuwaTextureSlot = keyof typeof WUWA_TEXTURE_SLOTS;

function textureSlots(): [WuwaTextureSlot, string][] {
  return Object.entries(WUWA_TEXTURE_SLOTS) as [WuwaTextureSlot, string][];
}

/** The outline hull's texture, in the same `textures` record as the main pass's. */
export const WUWA_OUTLINE_TEXTURE_SLOT = 'outline_main_tex';

/**
 * What shows through a part (WuwaThroughPasses): `sheer` M_CharV2_Com cloth covers by a share of
 * its texels (UseTranslucent), a `translucent` material of either toon base blends by its opacity.
 */
export type WuwaThrough = 'sheer' | 'translucent';

// The values of the `through` param (shaders/lighting/wuwa_through.wgsl)
const THROUGH_PARAM: Record<WuwaThrough, number> = { sheer: 1, translucent: 2 };

export interface WuwaOutline {
  // The OL_* pass material's name
  materialName: string;
  params: WuwaParamValues;
}

export interface WuwaMaterialDescriptor extends FamilyMaterialBase {
  materialType: 'wuwa';
  // The character's material slot (the glb material's name)
  materialName: string;
  variant: WuwaShaderVariant;
  customShaderId: string;
  materialKey: string;
  // Field -> value of WUWA_MATERIAL_PARAMS
  params: WuwaParamValues;
  // Slot (WuwaTextureSlot, or WUWA_OUTLINE_TEXTURE_SLOT) -> registered texture asset id
  textures: Readonly<Record<string, string>>;
  // Slot -> whether its file holds sRGB color (the cook's texture facts)
  srgb: Readonly<Record<string, boolean>>;
  // Slot -> its texture's own sampler state (the preset's, UE's address and filter as Unity enums)
  samplers: Readonly<Record<string, UnitySamplerState>>;
  // The section's outline pass, when it has one that draws
  outline?: WuwaOutline;
  // The passes around the bangs the slot takes part in (bangs.ts)
  bangs?: WuwaBangs;
  through?: WuwaThrough;
  // Whether the part casts the character shadow (the section's castShadow)
  castShadow: boolean;
  // A slot the family draws nowhere: a pass it does not implement, or an empty material
  hidden?: boolean;
  // Palette index of the head joint (resolved after the model's skin is known)
  objectFrameJoint?: number;
}

declare module '@renderer/material/types' {
  interface FamilyMaterialDescriptors {
    wuwa: WuwaMaterialDescriptor;
  }
}

export function wuwaShaderId(variant: WuwaShaderVariant): string {
  return `wuwa_${variant}_shader`;
}

export function wuwaVariantOfShaderId(id: string): WuwaShaderVariant | undefined {
  return WUWA_SHADER_VARIANTS.find((variant) => wuwaShaderId(variant) === id);
}

/** A slot's material identity; `swap` names the material swap it is drawn under, if any. */
export function wuwaMaterialKey(character: string, materialName: string, swap?: string): string {
  const key = `wuwa_${character}_${materialName}`;
  return swap ? `${key}~${swap}` : key;
}

/**
 * How a slot's material is drawn: by its base material and shading model (bases.ts). Undefined
 * for the passes that are not a main pass (outline, stencil, hair-through and face-shadow) and
 * the main slots the family draws nowhere.
 */
export function wuwaVariantOf(material: WuwaPresetMaterial): WuwaShaderVariant | undefined {
  return material.kind === 'main' ? wuwaBaseVariant(material) : undefined;
}

/**
 * A texture file (a path below the set's root, as preset.json names it) to the texture asset
 * it is registered as; undefined when the file is not published.
 */
export type WuwaTextureResolver = (file: string) => string | undefined;

interface WuwaPasses {
  main?: WuwaPresetMaterial;
  outlineName?: string;
  outline?: WuwaPresetMaterial;
  castShadow: boolean;
}

// The glb material of a section is named after its first pass, the main slot
function passesOf(preset: WuwaPreset, materialName: string): WuwaPasses {
  const { materials, sections } = preset;
  const section = sections.find((entry) => entry.passes[0] === materialName);
  const outlineName = section?.passes.find((pass) => materials[pass]?.kind === 'outline');
  return {
    main: materials[materialName],
    outlineName,
    outline: outlineName ? materials[outlineName] : undefined,
    castShadow: section?.castShadow ?? false,
  };
}

/**
 * The texture files the family samples for a character: those its drawn materials bind to a
 * slot. The rest (cube maps, type masks, the passes not yet implemented) are not loaded.
 */
export function wuwaSampledTextures(preset: WuwaPreset): string[] {
  const files = new Set<string>();
  for (const section of preset.sections) {
    const { main, outline } = passesOf(preset, section.passes[0]);
    if (!main || !wuwaVariantOf(main)) continue;
    for (const [slot, parameter] of textureSlots()) {
      const source = wuwaTextureParameter(main, slot, parameter);
      const file = source && main.textures[source];
      if (file) files.add(file);
    }
    const outlineTex = outline?.textures.MainTex;
    if (outlineTex) files.add(outlineTex);
  }
  for (const file of wuwaBangsTextures(preset)) files.add(file);
  return [...files];
}

/**
 * The family material of one glb material slot (a section's main pass). It joins its section's
 * outline pass (an OL_* slot on M_CharacterOutline) so the hull is drawn from the same
 * renderable. A material built under a swap (`swap`, its controller; `preset` the character's
 * with the swap's slots in place, wuwaSwappedPreset) has a key of its own.
 */
export function createWuwaMaterial(
  preset: WuwaPreset,
  materialName: string,
  textureId: WuwaTextureResolver,
  swap?: string,
): WuwaMaterialDescriptor {
  const { main: material, outline, outlineName, castShadow } = passesOf(preset, materialName);
  const variant = material ? wuwaVariantOf(material) : undefined;
  const textures: Record<string, string> = {};
  const srgb: Record<string, boolean> = {};
  const samplers: Record<string, UnitySamplerState> = {};
  const bind = (slot: string, source: WuwaPresetMaterial | undefined, parameter: string) => {
    const file = source?.textures[parameter];
    if (!file) return;
    const id = textureId(file);
    if (!id) {
      console.warn(`[wuwa] ${materialName}: texture ${file} is not in the asset set`);
      return;
    }
    textures[slot] = id;
    const sampler = source.samplers?.[parameter];
    srgb[slot] = sampler?.colorSpace === 'sRGB';
    if (sampler) {
      const { wrapU, wrapV, filterMode, aniso } = sampler;
      samplers[slot] = { wrapU, wrapV, filterMode, aniso };
    }
  };

  if (variant && material) {
    for (const [slot, parameter] of textureSlots()) {
      const source = wuwaTextureParameter(material, slot, parameter);
      if (source) bind(slot, material, source);
    }
    bind(WUWA_OUTLINE_TEXTURE_SLOT, outline, 'MainTex');
    bind(WUWA_HET_TEXTURE_SLOT, wuwaStencilMask(preset, materialName), 'Mask');
  }

  const through = material && variant ? wuwaThroughOf(material, variant) : undefined;
  const alphaMode: AlphaMode =
    variant === 'glass' || through === 'translucent'
      ? 'blend'
      : material?.state.blendMode === 'BLEND_Masked'
        ? 'mask'
        : 'opaque';
  const params = wuwaParamValues(WUWA_MATERIAL_PARAMS, material);
  params.alpha_cutoff = alphaMode === 'mask' ? (material?.state.alphaCutoff ?? 0.3333) : 0;
  // A glass base without a MainTex (M_Char_Glass) has no texture opacity term: the default white
  // texture bound in its place would make it opaque
  if (variant === 'glass' && !material?.textures.MainTex) params.opacity_intensity = 0;
  if (through) params.through = THROUGH_PARAM[through];
  if (variant && material) Object.assign(params, wuwaLayerParams(material, variant));
  params.face_v2 = variant === 'face' && material?.shader === 'M_CharV2_Com' ? 1 : 0;

  if (!material) {
    console.warn(`[wuwa] glb material ${materialName} is not in preset.json, not drawn`);
  } else if (!variant && !wuwaHiddenAtRest(material)) {
    console.warn(
      `[wuwa] ${materialName}: ${material.shader} (${material.state.shadingModel}) has no shader yet, not drawn`,
    );
  }

  return {
    materialType: 'wuwa',
    materialName,
    variant: variant ?? 'common',
    customShaderId: wuwaShaderId(variant ?? 'common'),
    materialKey: wuwaMaterialKey(preset.character, materialName, swap),
    params,
    textures,
    srgb,
    samplers,
    outline:
      variant && outline && outlineName
        ? {
            materialName: outlineName,
            params: {
              ...wuwaParamValues(WUWA_OUTLINE_PARAMS, outline),
              outline_alpha_clip:
                outline.state.blendMode === 'BLEND_Masked'
                  ? (outline.state.alphaCutoff ?? 0.3333)
                  : 0,
            },
          }
        : undefined,
    bangs: variant
      ? wuwaBangs(preset, materialName, variant === 'face', WUWA_HET_TEXTURE_SLOT in textures)
      : undefined,
    through,
    castShadow,
    hidden: !variant,
    alphaMode,
    alphaCutoff: params.alpha_cutoff as number,
    doubleSided: material?.state.twoSided ?? false,
  };
}

// Fur cuts its strands by the clip value whatever UseTranslucent says; a dither of an opaque
// material clips nothing
function wuwaThroughOf(
  material: WuwaPresetMaterial,
  variant: WuwaShaderVariant,
): WuwaThrough | undefined {
  if (variant !== 'common_v2' && variant !== 'common') return undefined;
  const on = (key: string) => material.keywords?.includes(key) ?? false;
  if (material.state.blendMode === 'BLEND_Translucent') return 'translucent';
  if (variant === 'common') return undefined;
  if (material.state.blendMode === 'BLEND_Masked' && on('UseTranslucent') && !on('UseFurry')) {
    return 'sheer';
  }
  return undefined;
}

/** The joint the face shades in when the preset names none: the Biped rig's head bone. */
export const WUWA_HEAD_JOINT = 'Bip001Head';

// The face and eye read the light in the head's frame, M_CharV2_Com's hair the camera's pitch
const HEAD_FRAME_VARIANTS: ReadonlySet<WuwaShaderVariant> = new Set(['face', 'eye', 'hair_v2']);

/** Points a face, eye or V2 hair material at its skin's head joint (palette index in `jointNames`). */
export function wuwaResolveObjectFrame(
  material: WuwaMaterialDescriptor,
  jointNames: readonly string[],
  headJoint = WUWA_HEAD_JOINT,
): void {
  if (!HEAD_FRAME_VARIANTS.has(material.variant)) return;
  const joint = jointNames.indexOf(headJoint);
  if (joint < 0) {
    console.warn(
      `[wuwa] ${material.materialName}: skin has no ${headJoint}, it is shaded in the model frame`,
    );
    return;
  }
  material.objectFrameJoint = joint;
  material.params = { ...material.params, object_frame_joint: joint };
}
