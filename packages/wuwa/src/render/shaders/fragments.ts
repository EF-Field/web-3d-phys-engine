import type { ShaderFragmentSource } from '@renderer/webGPU/core/shaders/registry';
import { WUWA_SHADER_VARIANTS, type WuwaShaderVariant } from '../material/descriptor';
import { wuwaEffectSlots } from '../material/layers';
import { wuwaParamsWgsl } from '../material/params';
import { wuwaMaterialBindingsWgsl, wuwaOutlineBindingsWgsl, wuwaSamplerName } from '../resources';
import { wuwaFaceShadowBindingsWgsl, wuwaStencilBindingsWgsl } from '../bangsResources';

// The family's .wgsl files, keyed by their path relative to this directory: the same key space as
// the renderer's own fragments, so an include path names one fragment whichever tree holds it.
// Vite expands the glob statically; its options must stay an inline object literal.
const files = import.meta.glob<string>('./**/*.wgsl', { eager: true, import: 'default' });

const WUWA_SHADER_FILES: ReadonlyMap<string, string> = new Map(
  Object.entries(files).map(([path, source]) => [path.replace(/^\.\//, ''), source]),
);

export const WUWA_PARAMS_FRAGMENT = 'generated/wuwa_params.wgsl';
export const WUWA_MATERIAL_BINDINGS_FRAGMENT = 'generated/wuwa_material_bindings.wgsl';
export const WUWA_OUTLINE_BINDINGS_FRAGMENT = 'generated/wuwa_outline_bindings.wgsl';
export const WUWA_STENCIL_BINDINGS_FRAGMENT = 'generated/wuwa_stencil_bindings.wgsl';
export const WUWA_FACE_SHADOW_BINDINGS_FRAGMENT = 'generated/wuwa_face_shadow_bindings.wgsl';
// The face variant shaded wholly in shadow, under the bangs' shadow (WUWA_FACE_SHADOWED)
export const WUWA_FACE_SHADOWED_FRAGMENT = 'generated/wuwa_variant_face_shadowed.wgsl';

/** The constants a variant's module is compiled with (WUWA_HAIR picks the hair's specular). */
export function wuwaVariantFragment(variant: WuwaShaderVariant): string {
  return `generated/wuwa_variant_${variant}.wgsl`;
}

function variantConstants(variant: WuwaShaderVariant, faceShadowed: boolean): string {
  return [
    `const WUWA_HAIR: bool = ${variant === 'hair'};`,
    `const WUWA_FACE_SHADOWED: bool = ${faceShadowed};`,
    effectReads(variant),
  ].join('\n');
}

// The effect layers' texture reads, from the slots the variant lends them (material/layers.ts)
function effectReads(variant: WuwaShaderVariant): string {
  const slots = wuwaEffectSlots(variant);
  const read = (slot: string | undefined) =>
    slot
      ? `return textureSample(${slot}, ${wuwaSamplerName(slot)}, uv);`
      : 'return vec4<f32>(0.0);';
  return `fn wuwa_second_texel(uv: vec2<f32>) -> vec4<f32> {
    ${read(slots?.Second_RGB)}
}

fn wuwa_effect_mask_texel(uv: vec2<f32>) -> vec4<f32> {
    ${read(slots?.R_Noise_A_Mask)}
}
`;
}

const GENERATED: ReadonlyMap<string, () => string> = new Map([
  [WUWA_PARAMS_FRAGMENT, wuwaParamsWgsl],
  [WUWA_MATERIAL_BINDINGS_FRAGMENT, wuwaMaterialBindingsWgsl],
  [WUWA_OUTLINE_BINDINGS_FRAGMENT, wuwaOutlineBindingsWgsl],
  [WUWA_STENCIL_BINDINGS_FRAGMENT, wuwaStencilBindingsWgsl],
  [WUWA_FACE_SHADOW_BINDINGS_FRAGMENT, wuwaFaceShadowBindingsWgsl],
  [WUWA_FACE_SHADOWED_FRAGMENT, () => variantConstants('face', true)],
  ...WUWA_SHADER_VARIANTS.map((variant): [string, () => string] => [
    wuwaVariantFragment(variant),
    () => variantConstants(variant, false),
  ]),
]);

/** One of the family's .wgsl files, by its include path. */
export function wuwaShaderFile(path: string): string | undefined {
  return WUWA_SHADER_FILES.get(path);
}

/** A fragment of the family's shaders: one of its files, or one its tables generate. */
export const wuwaShaderFragment: ShaderFragmentSource = (path) =>
  WUWA_SHADER_FILES.get(path) ?? GENERATED.get(path)?.();
