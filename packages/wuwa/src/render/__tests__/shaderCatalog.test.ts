import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { composeShaderSource } from '@renderer/webGPU/core/shaders/compose';
import { WUWA_SHADER_VARIANTS, wuwaShaderId } from '../material/descriptor';
import {
  isWuwaShaderId,
  WUWA_FACE_SHADOW_SHADER_ID,
  WUWA_FACE_SHADOWED_SHADER_ID,
  WUWA_OUTLINE_SHADER_ID,
  WUWA_STENCIL_SHADER_ID,
  wuwaShaderModules,
} from '../shaderModules';
import { wuwaShaderFragment } from '../shaders/fragments';

describe('wuwa shader catalog', () => {
  const modules = wuwaShaderModules();

  it('lists one module per variant and per pass, each its own', () => {
    expect(modules.map((module) => module.id).sort()).toEqual(
      [
        ...WUWA_SHADER_VARIANTS.map(wuwaShaderId),
        WUWA_OUTLINE_SHADER_ID,
        WUWA_STENCIL_SHADER_ID,
        WUWA_FACE_SHADOW_SHADER_ID,
        WUWA_FACE_SHADOWED_SHADER_ID,
      ].sort(),
    );
    for (const module of modules) {
      expect(isWuwaShaderId(module.id)).toBe(true);
      expect(module.sourceCode).not.toBe('');
    }
  });

  it('composes every module from fragments that all resolve', () => {
    for (const module of modules) {
      expect(() => composeShaderSource(module, wuwaShaderFragment)).not.toThrow();
    }
  });

  // No WGSL compiler runs under Node: WUWA_WGSL_OUT=<dir> writes every composed module there for
  // an offline validator (`naga <file>.wgsl`); without it the test is skipped.
  it.runIf(process.env.WUWA_WGSL_OUT)('writes every module for an offline validator', () => {
    const dir = process.env.WUWA_WGSL_OUT!;
    fs.mkdirSync(dir, { recursive: true });
    for (const module of modules) {
      fs.writeFileSync(
        path.join(dir, `${module.id}.wgsl`),
        composeShaderSource(module, wuwaShaderFragment),
      );
    }
  });
});
