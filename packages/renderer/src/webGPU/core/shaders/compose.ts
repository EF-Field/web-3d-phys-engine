import { paramLayout, paramStructWGSL } from '../../../params/layout';
import {
  SHADER_PARAMS_GROUP,
  SHADING_FRAME_SHADER_PARAMS_GROUP,
  shaderParamsLayout,
  shaderParamsWGSL,
} from './params';
import { resolveShaderFragment, type ShaderFragmentSource } from './registry';
import type { ShaderModule } from './types/shader';

/**
 * A module's WGSL as it is compiled: its include fragments in order, the runtimeParams block and
 * the param structs generated from their declarations, then its main file (WGSL declarations at
 * module scope may come after their use). Defines are resolved by the compiler.
 */
export function composeShaderSource(module: ShaderModule, families?: ShaderFragmentSource): string {
  const parts: string[] = [];
  for (const include of module.includes ?? []) {
    const source = resolveShaderFragment(include, families);
    if (source === undefined) {
      throw new Error(`Shader fragment not found: ${include} (included by ${module.id})`);
    }
    parts.push(`// === ${include} ===\n${source.trim()}`);
  }
  const params = shaderParamsWGSL(
    shaderParamsLayout(module.runtimeParams),
    module.shadingFrame ? SHADING_FRAME_SHADER_PARAMS_GROUP : SHADER_PARAMS_GROUP,
  );
  if (params) {
    parts.push(`// === generated: ${module.id} runtimeParams ===\n${params}`);
  }
  for (const [struct, schema] of Object.entries(module.paramStructs ?? {})) {
    parts.push(`// === generated: ${struct} ===\n${paramStructWGSL(struct, paramLayout(schema))}`);
  }
  parts.push(`// === ${module.fileName} (main) ===\n${module.sourceCode.trim()}`);
  return parts.join('\n\n');
}
