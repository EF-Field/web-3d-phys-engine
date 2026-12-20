import { type ParamLayout, packParams, paramLayout, paramStructWGSL } from '../../../params/layout';
import type { ParamSchema } from '../../../params/schema';

// Group 3 is the regular material family's material group; binding 0 is MaterialUniforms. A
// shader that reads the shading frame has it at group 2 (ShaderModule.shadingFrame).
export const SHADER_PARAMS_GROUP = 3;
export const SHADING_FRAME_SHADER_PARAMS_GROUP = 2;
export const SHADER_PARAMS_BINDING = 1;

/**
 * Byte layout of a shader module's `runtimeParams` block (a ParamSchema).
 *
 * The declaration is the single source of truth for three derived things that must agree: this
 * layout, the WGSL struct emitted next to it, and the CPU packer below. The binding exists for
 * every regular material, whether its shader declares params or not, so an empty declaration
 * still has the minimum uniform size.
 */
export function shaderParamsLayout(params: ParamSchema | undefined): ParamLayout {
  return paramLayout(params);
}

/**
 * Pack a material's `shaderParams` overrides over the declared defaults.
 */
export function packShaderParams(
  layout: ParamLayout,
  overrides: Record<string, unknown> = {},
): ArrayBuffer {
  return packParams(layout, overrides);
}

/**
 * The WGSL the shader sees: `shader_params.<declared name>`. Field names are emitted verbatim,
 * so the declaration key is the name in both languages and there is no mapping to get wrong.
 */
export function shaderParamsWGSL(layout: ParamLayout, group = SHADER_PARAMS_GROUP): string {
  if (layout.fields.length === 0) {
    return '';
  }
  return [
    paramStructWGSL('ShaderParams', layout),
    '',
    `@group(${group}) @binding(${SHADER_PARAMS_BINDING}) var<uniform> shader_params: ShaderParams;`,
  ].join('\n');
}
