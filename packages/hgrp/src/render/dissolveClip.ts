import { HGRP_MATERIAL_PARAMS_LAYOUT, hgrpSubsystem } from './material';
import { resolveShaderFragment } from '@renderer/webGPU/core/shaders/registry';
import { hgrpShaderFragment } from './shaders/fragments';

// The WGSL a depth-only pass splices in for its dissolve pipeline: the uniform struct, the
// group-3 declarations and vertex output and the subsystem's hook include itself. The UV-space
// helpers (core/unity_uv.wgsl) are the pass's own: its cutout entries read them too.
export function hgrpDissolveClipWgsl(): string {
  const fragment = (path: string): string => {
    const source = resolveShaderFragment(path, hgrpShaderFragment);
    if (source === undefined) {
      throw new Error(`HGRP dissolve clip: fragment ${path} is not registered`);
    }
    return source;
  };
  return [
    HGRP_MATERIAL_PARAMS_LAYOUT.wgsl,
    fragment('passes/hgrp_dissolve_clip.wgsl'),
    fragment(hgrpSubsystem('characterDissolve').wgsl!.include),
  ].join('\n');
}
