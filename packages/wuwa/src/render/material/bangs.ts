import { type ParamLayout, paramLayout, paramStructWGSL } from '@renderer/params/layout';
import type { WuwaPassKind, WuwaPreset, WuwaPresetMaterial } from '../../formats/preset';
import {
  scalar,
  schemaOf,
  vector,
  type WuwaParam,
  type WuwaParamValues,
  wuwaParamValues,
} from './params';

// The passes around the bangs (kb wuwa design/render-pipeline/extra-passes.md §2–4): the stencil
// stamp of the face and eye regions that show through the bangs (HET_*, M_WriteStencil), the bangs
// drawn again over those regions (HETA_*, IsHairHET) and the bangs' shadow on the face (FS_*,
// M_FaceShadowMesh). UE draws them into its GBuffer by render queue under stencil and write-mask
// state the shader dump does not hold; how they map onto a forward pass is ours
// (WuwaBangsPasses).

/**
 * The stencil bits of the passes. Both stay clear of the bits the renderer's scene color
 * adjustment reads (its read mask 71), so a wuwa character is not taken for a character there.
 */
export const WUWA_STENCIL_HET_BIT = 8;
export const WUWA_STENCIL_FACE_SHADOW_BIT = 128;

/**
 * The share of the bangs laid back over the face and eye regions they leave, times the HETA
 * material's OpacityIntensity. In the game the eyes and brows show through the bangs clear, so
 * nothing is laid back.
 */
export const WUWA_HAIR_THROUGH_VEIL = 0;

/** The texture slot of a HET pass's _HET mask, in the main material's `textures` record. */
export const WUWA_HET_TEXTURE_SLOT = 'het_mask_tex';

const derived = (value: number): WuwaParam => ({
  source: { derived: true },
  definition: { type: 'f32', default: value },
});

/** A HET pass's block (`WuwaStencilParams`). */
export const WUWA_STENCIL_PARAMS = {
  alpha_cutoff: derived(0.3333),
  // 0: the whole part stamps. The eye's mask is laid out on UV2 behind a parallax (UseUV2), and
  // the vertex layout carries no UV2
  use_mask: derived(0),
} as const satisfies Record<string, WuwaParam>;

/** An FS pass's block (`WuwaFaceShadowParams`). */
export const WUWA_FACE_SHADOW_PARAMS = {
  // The bangs' shift onto the face, in the component's UE axes (x forward, y right, z up) and
  // centimetres
  position_offset: vector('PositionOffset', [0, -0.3, -0.5, 0]),
  // Vertex color R scales the shift
  use_distance_offset: scalar('UseDistanceOffset', 0),
} as const satisfies Record<string, WuwaParam>;

export const WUWA_STENCIL_LAYOUT: ParamLayout = paramLayout(schemaOf(WUWA_STENCIL_PARAMS));
export const WUWA_FACE_SHADOW_LAYOUT: ParamLayout = paramLayout(schemaOf(WUWA_FACE_SHADOW_PARAMS));

export function wuwaStencilParamsWgsl(): string {
  return paramStructWGSL('WuwaStencilParams', WUWA_STENCIL_LAYOUT);
}

export function wuwaFaceShadowParamsWgsl(): string {
  return paramStructWGSL('WuwaFaceShadowParams', WUWA_FACE_SHADOW_LAYOUT);
}

/** The bangs passes one glb material slot takes part in. */
export interface WuwaBangs {
  // The section stamps WUWA_STENCIL_HET_BIT (its HET_* pass)
  stencil?: { materialName: string; params: WuwaParamValues };
  // The section is hair drawn around the stamp and veiled over it (its HETA_* pass)
  hairThrough?: { materialName: string; opacity: number };
  // The section casts the bangs' shadow onto the face (its FS_* pass)
  faceShadow?: { materialName: string; params: WuwaParamValues };
  // The slot is a face of a character with an FS pass: the share of the full shadow it takes
  // under that shadow (FS's SolidShadowStrength)
  faceShadowStrength?: number;
}

interface WuwaPass {
  name: string;
  material: WuwaPresetMaterial;
}

// The extra passes of kind `kind` on the section whose main slot is `materialName`
function sectionPass(
  preset: WuwaPreset,
  materialName: string,
  kind: WuwaPassKind,
): WuwaPass | undefined {
  const section = preset.sections.find((entry) => entry.passes[0] === materialName);
  for (const name of section?.passes.slice(1) ?? []) {
    const material = preset.materials[name];
    if (material?.kind === kind) return { name, material };
  }
  return undefined;
}

function anyPass(preset: WuwaPreset, kind: WuwaPassKind): WuwaPresetMaterial | undefined {
  for (const section of preset.sections) {
    for (const name of section.passes) {
      const material = preset.materials[name];
      if (material?.kind === kind) return material;
    }
  }
  return undefined;
}

// A HET material whose _HET mask the stamp can sample: laid out on UV0
function maskedStencil(material: WuwaPresetMaterial): boolean {
  return material.textures.Mask !== undefined && !material.keywords?.includes('UseUV2');
}

/** The HET material whose mask a slot's stamp samples, if it has one. */
export function wuwaStencilMask(
  preset: WuwaPreset,
  materialName: string,
): WuwaPresetMaterial | undefined {
  const pass = sectionPass(preset, materialName, 'stencil');
  return pass && maskedStencil(pass.material) ? pass.material : undefined;
}

/** The mask files the stamps sample. */
export function wuwaBangsTextures(preset: WuwaPreset): string[] {
  const files: string[] = [];
  for (const section of preset.sections) {
    const mask = wuwaStencilMask(preset, section.passes[0])?.textures.Mask;
    if (mask) files.push(mask);
  }
  return files;
}

/**
 * The bangs passes of a drawn slot; `masked`: whether its stamp's mask texture is bound
 * (WUWA_HET_TEXTURE_SLOT). Undefined when it takes part in none.
 */
export function wuwaBangs(
  preset: WuwaPreset,
  materialName: string,
  isFace: boolean,
  masked: boolean,
): WuwaBangs | undefined {
  const bangs: WuwaBangs = {};
  const stencil = sectionPass(preset, materialName, 'stencil');
  if (stencil) {
    const params = wuwaParamValues(WUWA_STENCIL_PARAMS, stencil.material);
    params.alpha_cutoff = stencil.material.state.alphaCutoff;
    params.use_mask = masked ? 1 : 0;
    bangs.stencil = { materialName: stencil.name, params };
  }
  const hairThrough = sectionPass(preset, materialName, 'hairThrough');
  if (hairThrough) {
    bangs.hairThrough = {
      materialName: hairThrough.name,
      opacity: WUWA_HAIR_THROUGH_VEIL * (hairThrough.material.floats.OpacityIntensity ?? 1),
    };
  }
  const faceShadow = sectionPass(preset, materialName, 'faceShadow');
  if (faceShadow) {
    bangs.faceShadow = {
      materialName: faceShadow.name,
      params: wuwaParamValues(WUWA_FACE_SHADOW_PARAMS, faceShadow.material),
    };
  }
  const receives = isFace ? anyPass(preset, 'faceShadow') : undefined;
  if (receives) bangs.faceShadowStrength = receives.floats.SolidShadowStrength ?? 0.5;
  return Object.keys(bangs).length > 0 ? bangs : undefined;
}
