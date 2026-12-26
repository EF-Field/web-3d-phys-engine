import { type ShaderFragmentSource, shaderFileTree } from '@renderer/webGPU/core/shaders/registry';
import { hgrpGeneratedFragment } from '../material/wgsl';

// The family's .wgsl files, keyed by their path relative to this directory: the same key space
// as the renderer's own fragments (relative to its shaders/), so an include path names one
// fragment whichever tree holds it. Vite expands the glob statically; its options must stay an
// inline object literal.
const files = import.meta.glob<string>('./**/*.wgsl', { eager: true, import: 'default' });

const HGRP_SHADER_FILES: ReadonlyMap<string, string> = shaderFileTree(files);

/** One of the family's .wgsl files, by its include path. */
export function hgrpShaderFile(path: string): string | undefined {
  return HGRP_SHADER_FILES.get(path);
}

/**
 * A fragment of the family's shaders: one of its files, or one its contract generates (whose
 * hook includes are read from the family's files, then the renderer's through `lookup`).
 */
export const hgrpShaderFragment: ShaderFragmentSource = (path, lookup) =>
  HGRP_SHADER_FILES.get(path) ??
  hgrpGeneratedFragment(path, (include) => HGRP_SHADER_FILES.get(include) ?? lookup(include));
