import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  HGRP_STATIC_SUBSYSTEMS,
  HGRP_TEXTURE_SLOTS_BY_VARIANT,
  HGRP_TRANSPARENT_DEPTH_ONLY_SHADER_ID,
  HGRP_UNIMPLEMENTED_SLOTS,
  hgrpAllTextureBindings,
  hgrpApplicableSubsystems,
  hgrpGroup2BindingsFragment,
  hgrpParticleShaderId,
  HGRPPermutation,
  hgrpPermutationForShaderId,
  hgrpPermutationShaderId,
  HGRPShaderVariant,
  hgrpSlotOwners,
  hgrpSubsystemInclude,
} from '../material';
import {
  createShaderModules,
  FLOW_INSTANCED_SHADER_ID,
  ICON_INSTANCED_SHADER_ID,
} from '@renderer/webGPU/core/shaders/create';
import {
  deriveHGRPShaderModule,
  HGRP_PASS_SHADERS,
  hgrpDepthPrepassShaderId,
  HGRPPassShader,
  hgrpPassShaderId,
  hgrpShaderModules,
} from '../shaderModules';
import { hgrpDissolveClipWgsl } from '../dissolveClip';
import {
  resolveShaderFragment as resolveFile,
  shaderFragmentRegistry,
} from '@renderer/webGPU/core/shaders/registry';
import { hgrpShaderFile, hgrpShaderFragment } from '../shaders/fragments';
import { composeShaderSource } from '@renderer/webGPU/core/shaders/compose';
import { ShaderModule } from '@renderer/webGPU/core/shaders/types/shader';

// A fragment as the renderer resolves it with the HGRP family registered
const fragment = (path: string) => resolveFile(path, hgrpShaderFragment);

// The variants with a depth pre-draw, and the files their main draw's own discards live in
const DEPTH_PREPASS_MAINS: Partial<Record<HGRPShaderVariant, string[]>> = {
  CharacterNPR: ['lighting/hgrp_npr_surface.wgsl'],
  CharacterNPR_Skin: ['materials/HGRPSkin.wgsl'],
  CharacterNPR_Hair: ['materials/HGRPHair.wgsl', 'lighting/hgrp_hair_shading.wgsl'],
  CharacterNPR_Eye: ['materials/HGRPEye.wgsl', 'lighting/hgrp_eye_shading.wgsl'],
};

const VARIANTS = Object.keys(HGRP_TEXTURE_SLOTS_BY_VARIANT) as HGRPShaderVariant[];

function allOn(variant: HGRPShaderVariant): HGRPPermutation {
  return { variant, enabled: hgrpApplicableSubsystems(variant).map((s) => s.id) };
}

function allOff(variant: HGRPShaderVariant): HGRPPermutation {
  return { variant, enabled: [] };
}

// The permutations the two checked-in characters resolve to (dump script --presets).
const REAL_PERMUTATIONS: HGRPPermutation[] = [
  { variant: 'CharacterNPR_Skin', enabled: ['ramp', 'shadowLut', 'normal'] },
  {
    variant: 'CharacterNPR_Skin',
    enabled: ['ramp', 'shadowLut', 'normal', 'sdf', 'skinHighlight', 'emotion'],
  },
  { variant: 'CharacterNPR', enabled: ['ramp', 'normal', 'spec', 'metallicGloss'] },
  { variant: 'CharacterNPR', enabled: ['normal', 'spec', 'metallicGloss'] },
  { variant: 'CharacterNPR', enabled: ['ramp', 'normal', 'spec', 'metallicGloss', 'emission'] },
  {
    variant: 'CharacterNPR',
    enabled: ['ramp', 'shadowLut', 'normal', 'spec', 'metallicGloss', 'emission'],
  },
  { variant: 'CharacterNPR', enabled: ['normal', 'metallicGloss'] },
  {
    variant: 'CharacterNPR_Hair',
    enabled: ['ramp', 'spec', 'metallicGloss', 'hairLines', 'hairSplitNormal', 'browThrough'],
  },
  {
    variant: 'CharacterNPR_Hair',
    enabled: ['ramp', 'spec', 'metallicGloss', 'hairLines', 'hairSplitNormal'],
  },
  // _NORMALMAP alone: both hair normals from _BumpMap (wulfa / ardelia hair_02)
  {
    variant: 'CharacterNPR_Hair',
    enabled: ['ramp', 'shadowLut', 'normal', 'spec', 'metallicGloss', 'emission', 'hairLines'],
  },
  {
    variant: 'CharacterNPR_Skin',
    enabled: ['ramp', 'shadowLut', 'sdf', 'skinHighlight', 'emotion'],
  },
  { variant: 'CharacterNPR_Eye', enabled: ['ramp', 'shadowLut'] },
  { variant: 'CharacterNPR_Eye', enabled: ['ramp', 'eyeMatcap'] },
  { variant: 'CharacterNPR_VFX', enabled: [] },
  // wpn_sword_0021_ink's ink trail quads (M_fx_endminf_shuimo_33 / _34)
  { variant: 'VFXBaseV2', enabled: ['sampleTex0', 'sampleTex1', 'sampleTex2', 'softBlend'] },
  // M_fx_zhuangfy_cyt_jz_20: the scene re-read pushed toward its colour strip
  { variant: 'VFXRefract', enabled: ['refractMask', 'refractSaturation', 'refractSoftBlend'] },
  // M_fx_liino_kv_130: the scene-edge band after the rim, on a soft sheet
  { variant: 'VFXBaseV2', enabled: ['sampleTex0', 'softBlend', 'fresnel', 'edgeColor'] },
  // The entity effect overlays' VFXAdvance keyword sets
  { variant: 'VFXAdvance', enabled: [] },
  { variant: 'VFXAdvance', enabled: ['vfxAdvanceBlend', 'vfxAdvanceCutOff'] },
  { variant: 'VFXAdvance', enabled: ['fresnel', 'vfxAdvanceBlend'] },
  { variant: 'VFXAdvance', enabled: ['vfxAdvanceMask'] },
  {
    variant: 'VFXAdvance',
    enabled: ['polarUv', 'screenUv', 'vfxAdvanceCutOff', 'vfxAdvanceDissolve'],
  },
  { variant: 'VFXCaptureMesh', enabled: ['screenUv', 'vfxAdvanceMask'] },
  { variant: 'VFXRefract', enabled: ['refractMask', 'refractPolarUv', 'refractFresnelMask'] },
  { variant: 'VFXRadialBlur', enabled: ['radialBlurMask', 'radialBlurPolarUv', 'radialBlurSoftBlend'] },
  {
    variant: 'CharacterNPR_VFX',
    enabled: ['vfxNormalMap', 'vfxEmission', 'vfxVertexOffset', 'vfxVertexOffsetMask'],
  },
  {
    variant: 'VFXBaseV2',
    enabled: ['sampleTex0', 'houdiniVatRigid', 'vfxFog', 'vfxLighting', 'vfxBright'],
  },
  { variant: 'VFXBaseV2', enabled: ['houdiniVatFluid'] },
  { variant: 'VFXBaseV2', enabled: ['houdiniVatParticle'] },
  {
    variant: 'VFXDitherAlpha',
    enabled: ['ditherNormalMap', 'ditherSubsurface', 'ditherSequenceFrameNormal'],
  },
  {
    variant: 'VFXWaterRefract',
    enabled: ['houdiniVat', 'waterDisturb', 'waterRefractNormal', 'waterRefractMask', 'waterRefractDissolve'],
  },
];

// Particle draws of the effect variants with a particle path: no TEXCOORD stream, Unity's default list, the common uv + custom
// data (with and without the next sheet frame), and streams that straddle TEXCOORD0/1 with
// single-component sources.
const PARTICLE_STREAM_LAYOUTS: string[][] = [
  ['position', 'color'],
  ['position', 'normal', 'color', 'uv'],
  ['position', 'normal', 'color', 'uv', 'uv2', 'custom1'],
  ['position', 'normal', 'color', 'uv', 'custom1', 'custom2'],
  ['position', 'color', 'uv', 'animBlend', 'center', 'ageLifetime', 'animFrame'],
  ['position', 'normal', 'color', 'uv', 'uv2', 'center', 'custom1X'],
  ['position', 'color', 'uv', 'custom1XY', 'custom2XYZ'],
];

// VFXDecal's particle box reads its own stream layout (center, size xyz, custom1.xyz)
const DECAL_PARTICLE_STREAMS = [
  'position',
  'normal',
  'color',
  'tangent',
  'center',
  'size',
  'custom1XYZ',
];

function particleShaderIds(): string[] {
  const decal = [allOff('VFXDecal'), allOn('VFXDecal')].map((permutation) =>
    hgrpParticleShaderId(hgrpPermutationShaderId(permutation), DECAL_PARTICLE_STREAMS),
  );
  return [
    ...decal,
    ...(
      [
        'CharacterNPR_VFX',
        'VFXBaseV2',
        'VFXRefract',
        'VFXRadialBlur',
        'VFXDitherAlpha',
        'VFXDitherAlphaNoLighting',
        'LitEffect',
        'VFXWater',
        'VFXWaterRefract',
        'VFXIce',
        'CharacterNPR',
      ] as const
    )
      .flatMap((variant) => [allOff(variant), allOn(variant)])
      .flatMap((permutation) =>
        PARTICLE_STREAM_LAYOUTS.map((streams) =>
          hgrpParticleShaderId(hgrpPermutationShaderId(permutation), streams),
        ),
      ),
  ];
}

// WGSL forbids two declarations of one name in the SAME scope (a nested scope may shadow).
// Worth checking here because a permutation's shader is spliced together from a material body
// and the hook fragments of whichever subsystems are on, all sharing one function scope: a
// name the material declares can collide with one a hook declares, and only in the
// permutations where both are present — so checking one permutation proves nothing. A WGSL
// parser alone does not catch it either; this is a scope check, not a syntax check. Module-scope
// functions are checked the same way: a helper that moves into a shared include while its old
// copy stays in a material file is declared twice in every module that composes both.
function findRedeclarations(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  // A for statement's initializer lives in a scope of its own that encloses the loop body, so
  // sibling loops may each declare their counter
  const scopes: { names: Set<string>; forStatement: boolean }[] = [
    { names: new Set(), forStatement: false },
  ];
  const clashes: string[] = [];
  const token = /(\bfor\s*\()|(\{)|(\})|\b(?:let|var|const|fn)\s+([A-Za-z_]\w*)/g;
  for (let m = token.exec(code); m !== null; m = token.exec(code)) {
    if (m[1]) {
      scopes.push({ names: new Set(), forStatement: true });
    } else if (m[2]) {
      scopes.push({ names: new Set(), forStatement: false });
    } else if (m[3]) {
      if (scopes.length > 1) scopes.pop();
      if (scopes.length > 1 && scopes[scopes.length - 1].forStatement) scopes.pop();
    } else {
      const scope = scopes[scopes.length - 1].names;
      if (scope.has(m[4])) clashes.push(m[4]);
      scope.add(m[4]);
    }
  }
  return clashes;
}

function derive(id: string): ShaderModule {
  const module = deriveHGRPShaderModule(id);
  expect(module, `no derived module for ${id}`).toBeDefined();
  return module!;
}

// The composed WGSL exactly as ShaderCompiler splices it (includes, then the main file).
function compose(module: ShaderModule): string {
  return [...(module.includes ?? []), module.fileName]
    .map((path) => {
      const source = fragment(path);
      expect(source, `${module.id}: fragment ${path} unresolved`).toBeDefined();
      return source!;
    })
    .join('\n');
}

// Every sampled or loaded texture must be declared in the same composed source, as a binding
// or as a function parameter — the check a WGSL compiler would make, run here without a GPU.
function expectTexturesDeclared(module: ShaderModule): void {
  const source = compose(module);
  const declared = new Set(
    Array.from(
      source.matchAll(
        /(?:var|[(,])\s*(\w+)\s*:\s*texture_(?:2d<f32>|2d_array<f32>|depth_2d|cube<f32>)/g,
      ),
    ).map((m) => m[1]),
  );
  const used = Array.from(
    source.matchAll(/texture(?:Sample|SampleLevel|Load|Dimensions)\(\s*(\w+)/g),
  ).map((m) => m[1]);
  for (const name of used) {
    expect(declared.has(name), `${module.id}: ${name} is sampled but not declared`).toBe(true);
  }
  for (const subsystem of HGRP_STATIC_SUBSYSTEMS) {
    for (const { fn } of subsystem.wgsl?.hooks ?? []) {
      const definitions = source.match(new RegExp(`fn\\s+${fn}\\s*\\(`, 'g')) ?? [];
      const referenced = new RegExp(`\\b${fn}\\s*\\(`).test(source);
      if (referenced) {
        expect(definitions.length, `${module.id}: ${fn} defined once`).toBe(1);
      }
    }
  }
}

describe('shader catalog', () => {
  const modules = [...createShaderModules(), ...hgrpShaderModules()];

  it('registers every .wgsl file by its path relative to its own shaders/ tree', () => {
    expect(shaderFragmentRegistry.has('core/uniforms.wgsl')).toBe(true);
    expect(shaderFragmentRegistry.has('materials/HGRPNpr.wgsl')).toBe(false);
    expect(hgrpShaderFile('materials/HGRPNpr.wgsl')).toBeDefined();
    expect(hgrpShaderFile('passes/hgrp_outline.wgsl')).toBeDefined();
    expect(hgrpShaderFile('lighting/hgrp/ramp.wgsl')).toBeDefined();
    expect(fragment('lighting/hgrp/ramp.wgsl')).toBe(hgrpShaderFile('lighting/hgrp/ramp.wgsl'));
    for (const key of shaderFragmentRegistry.keys()) {
      expect(key.startsWith('./')).toBe(false);
    }
  });

  it('resolves generated fragments through the family that generates them', () => {
    expect(resolveFile('generated/hgrp_material_params.wgsl')).toBeUndefined();
    expect(fragment('generated/hgrp_material_params.wgsl')).toContain(
      'struct HGRPMaterialParams {',
    );
    expect(shaderFragmentRegistry.has('generated/hgrp_material_params.wgsl')).toBe(false);
    expect(fragment('generated/nothing.wgsl')).toBeUndefined();
    expect(fragment('lighting/no_such_file.wgsl')).toBeUndefined();
  });

  it('lists fixed modules with unique ids; HGRP material shaders are derived, not listed', () => {
    const ids = modules.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('default_shader');
    const outlines = ['hgrp_outline_shader', 'hgrp_outline_dissolve_shader'];
    expect(ids).toEqual(expect.arrayContaining(outlines));
    expect(ids.filter((id) => id.startsWith('hgrp_') && !outlines.includes(id))).toEqual([]);
  });

  it('resolves every fixed module source and include against the registry', () => {
    for (const module of modules) {
      expect(module.sourceCode.length, `${module.id} source`).toBeGreaterThan(0);
      compose(module);
    }
  });
});

describe('HGRP derived shader modules', () => {
  it('derives a material module for every variant, all subsystems off and all on', () => {
    for (const variant of VARIANTS) {
      for (const permutation of [allOff(variant), allOn(variant)]) {
        const id = hgrpPermutationShaderId(permutation);
        const module = derive(id);
        expect(module.id).toBe(id);
        expect(module.sourceCode.length).toBeGreaterThan(0);
        expectTexturesDeclared(module);
      }
    }
  });

  it('derives the modules of the checked-in characters and their pass shaders', () => {
    for (const permutation of REAL_PERMUTATIONS) {
      expectTexturesDeclared(derive(hgrpPermutationShaderId(permutation)));
      if (permutation.variant in DEPTH_PREPASS_MAINS) {
        expectTexturesDeclared(derive(hgrpDepthPrepassShaderId(permutation)));
      }
      if (permutation.enabled.includes('browThrough')) {
        expectTexturesDeclared(derive(hgrpPassShaderId('hairUnderBrow', permutation)));
      }
    }
  });

  // A discard of the main draw its depth pre-draw misses leaves a hole: the main draw tests Equal
  // against a depth it then throws away.
  it('repeats in the depth pre-draw every discard of the main draw', () => {
    const prepass = hgrpShaderFile('passes/hgrp_depth_prepass.wgsl')!;
    const discardingHooks = /\b(hgrp_brow_cutout|hgrp_character_dissolve|hgrp_uv2_color)\(/g;
    for (const [variant, files] of Object.entries(DEPTH_PREPASS_MAINS)) {
      const main = files.map((file) => hgrpShaderFile(file)!).join('\n');
      for (const [, hook] of main.matchAll(discardingHooks)) {
        expect(prepass, `${variant}: ${hook}`).toContain(`${hook}(`);
      }
      // The only other discard is the shared core's alpha clip
      const own = main.match(/\bdiscard;/g)?.length ?? 0;
      expect(own, `${variant} discards of its own`).toBe(variant === 'CharacterNPR_Hair' ? 1 : 0);
    }
    expect(prepass).toContain('hgrp_alpha_clip(');
    const underBrow = hgrpShaderFile('passes/hgrp_hair_under_brow.wgsl')!;
    for (const hook of ['hgrp_brow_cutout(', 'hgrp_character_dissolve(', 'hgrp_alpha_clip(']) {
      expect(underBrow.split('fn fs_main')[0]).toContain(hook);
    }
    // What one file calls for all four variants is an identity where a variant's main draw
    // does not call it
    expect(
      hgrpApplicableSubsystems('CharacterNPR_Skin')
        .concat(hgrpApplicableSubsystems('CharacterNPR_Hair'))
        .concat(hgrpApplicableSubsystems('CharacterNPR_Eye'))
        .map((s) => s.id),
    ).not.toContain('uv2Color');
  });

  it('leaves a disabled subsystem out of the composed shader entirely (no dead sample)', () => {
    for (const variant of VARIANTS) {
      const source = compose(derive(hgrpPermutationShaderId(allOff(variant))));
      for (const binding of hgrpAllTextureBindings(variant)) {
        if (hgrpSlotOwners(binding.slot, variant).some((owner) => owner.tier === 'static')) {
          expect(source, `${variant} all-off mentions ${binding.wgslName}`).not.toMatch(
            new RegExp(`\\b${binding.wgslName}\\b`),
          );
        }
      }
    }
    const body = compose(
      derive(
        hgrpPermutationShaderId({
          variant: 'CharacterNPR_Skin',
          enabled: ['ramp', 'shadowLut', 'normal'],
        }),
      ),
    );
    expect(body).not.toMatch(/\bsdf_lightmap\b|\bsdf_mask\b|\bhighlight_map\b|\bemission_map\b/);
    expect(body).toMatch(/\bbump_map\b/);
  });

  // A slot of an effect variant reads its texture's own sampler state: sampled through any other
  // sampler, the authored wrap is lost (a clamped mask repeats). Every sampler the composed
  // stage declares counts against WebGPU's default limit of 16 per stage.
  it('samples an effect slot through its own sampler, within 16 samplers per stage', () => {
    for (const variant of VARIANTS) {
      const source = compose(derive(hgrpPermutationShaderId(allOn(variant))));
      const samplers = source.match(/:\s*sampler\s*;/g) ?? [];
      expect(
        samplers.length,
        `${variant} declares ${samplers.length} samplers`,
      ).toBeLessThanOrEqual(16);
      for (const binding of hgrpAllTextureBindings(variant)) {
        if (!binding.sampler) continue;
        const calls = Array.from(
          source.matchAll(
            new RegExp(`textureSample\\w*\\(\\s*${binding.wgslName}\\s*,\\s*(\\w+)`, 'g'),
          ),
        );
        for (const [, sampler] of calls) {
          expect(sampler, `${variant}: ${binding.wgslName} sampled through ${sampler}`).toBe(
            binding.sampler.wgslName,
          );
        }
      }
    }
  });

  it('generates a debug view that switches only over the slots the permutation binds', () => {
    const body: HGRPPermutation = {
      variant: 'CharacterNPR_Skin',
      enabled: ['ramp', 'shadowLut', 'normal'],
    };
    const source = compose(derive(hgrpPermutationShaderId(body)));
    const view = source.slice(source.indexOf('fn hgrp_debug_view('));
    expect(view).toMatch(/textureSample\(base_map, base_sampler, uv0\)/);
    expect(view).toMatch(/textureSample\(shadow_lut_tex, base_sampler, uv0\)/);
    expect(view).not.toMatch(/sdf_lightmap|highlight_map|emission_map|emotion_map/);
    for (const variant of VARIANTS) {
      expect(compose(derive(hgrpPermutationShaderId(allOff(variant))))).toContain(
        'fn hgrp_debug_view(',
      );
    }
  });

  it('rejects ids that are not canonical permutations', () => {
    expect(() => deriveHGRPShaderModule('hgrp_skin_shader+normal+ramp')).toThrow(/order/);
    expect(() => deriveHGRPShaderModule('hgrp_skin_shader+nothing')).toThrow(/static subsystem/);
    expect(() => deriveHGRPShaderModule('hgrp_eye_shader+sdf')).toThrow(/does not apply/);
    expect(deriveHGRPShaderModule('gltf_material_shader')).toBeUndefined();
    expect(deriveHGRPShaderModule('hgrp_outline_shader')).toBeUndefined();
  });

  it('derives a particle module: the material fragment stage over the particle vertex entry', () => {
    const module = derive(
      hgrpParticleShaderId('hgrp_vfxbase_shader+sampleTex0+softBlend', ['position', 'uv']),
    );
    const material = derive('hgrp_vfxbase_shader+sampleTex0+softBlend');
    expect(module.fileName).toBe(material.fileName);
    expect(module.includes).toContain('core/particle_expand.wgsl');
    expect(module.includes).toContain('core/hgrp_vfxbase_particle_vertex.wgsl');
    expect(module.includes).not.toContain('core/hgrp_vfxbase_mesh_vertex.wgsl');
    expect(module.includes).toContain(
      hgrpGroup2BindingsFragment(hgrpPermutationForShaderId(material.id)),
    );

    const iceModule = derive(hgrpParticleShaderId('hgrp_vfxice_shader', ['position', 'uv']));
    expect(iceModule.includes).toContain('core/hgrp_vfxice_particle_vertex.wgsl');
    expect(iceModule.includes).toContain('core/particle_expand.wgsl');

    const nprModule = derive(hgrpParticleShaderId('hgrp_npr_shader+ramp', ['position', 'uv']));
    expect(nprModule.includes).toContain('core/hgrp_npr_particle_vertex.wgsl');
    expect(nprModule.includes).toContain('core/particle_expand.wgsl');

    const depthOnlyModule = derive(HGRP_TRANSPARENT_DEPTH_ONLY_SHADER_ID);
    expect(depthOnlyModule.fileName).toBe('materials/HGRPVfxTransparentDepthOnly.wgsl');
  });

  // No WGSL compiler runs under Node, so syntax and type errors in a hook surface only when a
  // browser compiles the permutation. HGRP_WGSL_OUT=<dir> writes every composed module there for
  // an offline validator (`naga <file>.wgsl`); without it the test is skipped. Only the HGRP
  // modules — material permutations, the pass shaders of each, the outline and the VFXBaseV2
  // particle modules: their composed
  // source is final, while the other fixed modules still carry the #ifdef blocks and
  // shader_params splice ShaderCompiler resolves at compile time. The outline and the passes
  // include the shared HGRP libraries without the material's hooks, so a library that calls a
  // hook fails there and nowhere else.
  it.runIf(process.env.HGRP_WGSL_OUT)(
    'writes every HGRP permutation for an offline validator',
    () => {
      const dir = process.env.HGRP_WGSL_OUT!;
      fs.mkdirSync(dir, { recursive: true });
      const modules: ShaderModule[] = [
        ...VARIANTS.flatMap((variant) => [allOff(variant), allOn(variant)]).map((permutation) =>
          derive(hgrpPermutationShaderId(permutation)),
        ),
        ...REAL_PERMUTATIONS.map((permutation) => derive(hgrpPermutationShaderId(permutation))),
        ...(Object.keys(HGRP_PASS_SHADERS) as HGRPPassShader[]).flatMap((pass) => {
          const variant = HGRP_PASS_SHADERS[pass].variant;
          return [allOff(variant), allOn(variant)].map((permutation) =>
            derive(hgrpPassShaderId(pass, permutation)),
          );
        }),
        hgrpShaderModules().find((module) => module.id === 'hgrp_outline_shader')!,
        hgrpShaderModules().find((module) => module.id === 'hgrp_outline_dissolve_shader')!,
        derive(HGRP_TRANSPARENT_DEPTH_ONLY_SHADER_ID),
        ...particleShaderIds().map(derive),
        // The glTF material, its instanced draw, the instanced belt, icon and procedural shapes
        // splice no defines either
        createShaderModules().find((module) => module.id === 'gltf_material_shader')!,
        createShaderModules().find((module) => module.id === 'gltf_instanced_shader')!,
        createShaderModules().find((module) => module.id === FLOW_INSTANCED_SHADER_ID)!,
        createShaderModules().find((module) => module.id === ICON_INSTANCED_SHADER_ID)!,
        ...createShaderModules().filter((module) =>
          /^(procedural_instanced|scene_shadow_procedural)\+/.test(module.id),
        ),
      ];
      for (const module of modules) {
        // As the compiler composes it: generated param blocks included
        fs.writeFileSync(
          path.join(dir, `${module.id.replace(/[^\w+.-]/g, '_')}.wgsl`),
          composeShaderSource(module, hgrpShaderFragment),
        );
      }
      // The standalone depth-only passes, spliced as DepthPrepass.ts / CharacterShadowPass.ts
      // splice them (with the character dissolve's clip)
      for (const pass of ['depth_prepass', 'character_shadow']) {
        fs.writeFileSync(
          path.join(dir, `${pass}.wgsl`),
          [
            fragment('core/gltf_morphing.wgsl'),
            fragment('core/gltf_skinning.wgsl'),
            hgrpDissolveClipWgsl(),
            fragment(`passes/${pass}.wgsl`),
          ].join('\n'),
        );
      }
      // The particle shaders: final once their runtimeParams block is spliced in
      const particle = createShaderModules().find((m) => m.id === 'particle_unlit_shader')!;
      fs.writeFileSync(
        path.join(dir, `${particle.id}.wgsl`),
        composeShaderSource(particle, hgrpShaderFragment),
      );
      for (const compute of createShaderModules().filter((m) => m.type === 'compute')) {
        fs.writeFileSync(
          path.join(dir, `${compute.id}.wgsl`),
          composeShaderSource(compute, hgrpShaderFragment),
        );
      }
    },
  );

  it('declares no name twice in one scope, for every permutation and every fixed module', () => {
    const modules: ShaderModule[] = [
      ...createShaderModules(),
      ...hgrpShaderModules(),
      ...VARIANTS.flatMap((variant) => [allOff(variant), allOn(variant)]).map((permutation) =>
        derive(hgrpPermutationShaderId(permutation)),
      ),
      ...REAL_PERMUTATIONS.map((permutation) => derive(hgrpPermutationShaderId(permutation))),
      derive(HGRP_TRANSPARENT_DEPTH_ONLY_SHADER_ID),
    ];
    for (const module of modules) {
      expect(findRedeclarations(compose(module)), `${module.id} redeclares`).toEqual([]);
    }
  });

  it('gives a pass shader the suffix of the material it shades', () => {
    const hair: HGRPPermutation = {
      variant: 'CharacterNPR_Hair',
      enabled: ['ramp', 'browThrough'],
    };
    expect(hgrpPassShaderId('hairUnderBrow', hair)).toBe(
      'hgrp_hair_under_brow_shader+ramp+browThrough',
    );
    const iris: HGRPPermutation = { variant: 'CharacterNPR_Eye', enabled: ['ramp', 'eyeMatcap'] };
    expect(() => hgrpPassShaderId('hairUnderBrow', iris)).toThrow(/CharacterNPR_Hair/);
  });
});

// Shading sources of a variant: the hand-written fragments of its all-on material module and
// pass modules, minus the hook includes (a hook that is included but never called consumes
// nothing) and the generated fragments (which declare every binding by name).
function shadingSources(variant: HGRPShaderVariant): string {
  const hookIncludes = new Set(
    HGRP_STATIC_SUBSYSTEMS.flatMap((s) =>
      VARIANTS.flatMap((v) => {
        const include = hgrpSubsystemInclude(s, v);
        return include ? [include] : [];
      }),
    ),
  );
  const permutation = allOn(variant);
  const modules = [derive(hgrpPermutationShaderId(permutation))];
  if (variant === 'CharacterNPR_Hair') {
    modules.push(derive(hgrpPassShaderId('hairUnderBrow', permutation)));
  }
  return modules
    .flatMap((module) => [...(module.includes ?? []), module.fileName])
    .filter((path) => !path.startsWith('generated/') && !hookIncludes.has(path))
    .map((path) => fragment(path) ?? '')
    .join('\n');
}

// A variant's slot table is what the authored shader of that variant reads. Every slot is either
// consumed by our shading of that variant — sampled directly by its shading sources, or sampled
// by a hook those sources call — or declared in HGRP_UNIMPLEMENTED_SLOTS with what is missing;
// never bound and ignored. The reverse holds too: a slot whose sampling has landed must leave
// the unimplemented list, so the list is an honest debt record.
describe('HGRP texture slots: consumed by the variant or declared unimplemented', () => {
  for (const variant of VARIANTS) {
    it(`${variant}`, () => {
      const sources = shadingSources(variant);
      const unimplemented = HGRP_UNIMPLEMENTED_SLOTS[variant] ?? {};
      for (const { slot, wgslName } of hgrpAllTextureBindings(variant)) {
        const direct = new RegExp(`\\b${wgslName}\\b`).test(sources);
        const viaHook = hgrpSlotOwners(slot, variant).some((owner) => {
          const hook = owner.wgsl;
          const include = hgrpSubsystemInclude(owner, variant);
          return (
            !!hook &&
            !!include &&
            hook.hooks.some(({ fn }) => new RegExp(`\\b${fn}\\s*\\(`).test(sources)) &&
            new RegExp(`\\b${wgslName}\\b`).test(fragment(include) ?? '')
          );
        });
        const consumed = direct || viaHook;
        if (slot in unimplemented) {
          expect(
            consumed,
            `${variant} consumes ${slot} — remove it from HGRP_UNIMPLEMENTED_SLOTS`,
          ).toBe(false);
        } else {
          expect(
            consumed,
            `${variant} binds ${slot} (${wgslName}) but nothing consumes it and it is not declared unimplemented`,
          ).toBe(true);
        }
      }
    });
  }

  it('every hook include, default or per variant, defines each of its hooks exactly once', () => {
    for (const subsystem of HGRP_STATIC_SUBSYSTEMS) {
      if (!subsystem.wgsl) continue;
      const includes = new Set(VARIANTS.map((v) => hgrpSubsystemInclude(subsystem, v)!));
      for (const include of includes) {
        const source = fragment(include);
        expect(source, include).toBeDefined();
        for (const { fn } of subsystem.wgsl.hooks) {
          const matches = source!.match(new RegExp(`fn\\s+${fn}\\s*\\(`, 'g')) ?? [];
          expect(matches.length, `${subsystem.id}: ${fn} in ${include}`).toBe(1);
        }
      }
    }
  });
});
