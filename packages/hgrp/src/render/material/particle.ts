import type { HGRPShaderVariant } from './descriptor';
import {
  HGRPPermutation,
  hgrpPermutation,
  hgrpPermutationForShaderId,
  hgrpPermutationSuffix,
  hgrpShaderVariantName,
  hgrpSplitShaderId,
} from './permutation';

// The particle path of an HGRP effect material. A particle system draws its material with a
// vertex stage of its own — the instanced quad / mesh expansion of core/particle_expand.wgsl in
// place of the glTF mesh stage — and the material's fragment stage unchanged. Unity feeds such
// a shader through the ParticleSystemRenderer's vertex streams (m_VertexStreams, the cooked
// VfxRenderer.vertexStreams): position, normal, color and tangent go to their own semantics,
// every other stream is packed in list order, component by component, into TEXCOORD0,
// TEXCOORD1, ... — a stream may straddle two TEXCOORDs (uv + custom1 puts custom1.xy in
// TEXCOORD0.zw and custom1.zw in TEXCOORD1.xy). An effect shader reads TEXCOORD0/1 as float4
// (VFXDecal's particle box also TEXCOORD2), so the stream list decides what every component it
// reads means. This file is the one place that mapping lives:
//
//   stream        components  source in the particle vertex stage
//   uv            2           ParticleVertex.uv (texture-sheet frame applied)
//   uv2           2           ParticleVertex.uv_next (the next sheet frame)
//   animBlend     1           ParticleVertex.frame_blend
//   animFrame     1           ParticleVertexInput.inst_frame
//   center        3           ParticleVertexInput.inst_position
//   size          3           ParticleVertexInput.inst_size (Unity's SizeXYZ; sizeX, sizeXY
//                             its first one and two)
//   velocity      3           ParticleVertexInput.inst_velocity
//   ageLifetime   1           ParticleVertexInput.inst_age_percent
//   custom1       4           ParticleVertexInput.inst_custom1
//   custom2       4           ParticleVertexInput.inst_custom2
//   custom<n>X    1           its x (Unity's Custom<n>X stream)
//   custom<n>XY   2           its x, y
//   custom<n>XYZ  3           its x, y, z
//
// A component no stream fills reads as the input assembler widens a short attribute: 0 for x,
// y and z, 1 for w. A stream the engine does not feed (rotation, random, ...) cannot be placed,
// so it is rejected when it falls inside the components the shader reads.
//
// The particle shader id carries the material permutation and the streams that reach the
// read components, so equal layouts share one module:
//
//   hgrp_vfxbase_particle_shader@uv-custom1+sampleTex0+softBlend

export const HGRP_PARTICLE_STREAMS = {
  uv: { components: 2, source: 'particle.uv' },
  uv2: { components: 2, source: 'particle.uv_next' },
  animBlend: { components: 1, source: 'particle.frame_blend' },
  animFrame: { components: 1, source: 'input.inst_frame' },
  center: { components: 3, source: 'input.inst_position' },
  size: { components: 3, source: 'input.inst_size' },
  sizeX: { components: 1, source: 'input.inst_size.x' },
  sizeXY: { components: 2, source: 'input.inst_size' },
  velocity: { components: 3, source: 'input.inst_velocity' },
  ageLifetime: { components: 1, source: 'input.inst_age_percent' },
  custom1: { components: 4, source: 'input.inst_custom1' },
  custom2: { components: 4, source: 'input.inst_custom2' },
  custom1X: { components: 1, source: 'input.inst_custom1.x' },
  custom1XY: { components: 2, source: 'input.inst_custom1' },
  custom1XYZ: { components: 3, source: 'input.inst_custom1' },
  custom2X: { components: 1, source: 'input.inst_custom2.x' },
  custom2XY: { components: 2, source: 'input.inst_custom2' },
  custom2XYZ: { components: 3, source: 'input.inst_custom2' },
} as const satisfies Record<string, { components: number; source: string }>;

export type HGRPParticleStream = keyof typeof HGRP_PARTICLE_STREAMS;

// Streams bound to a semantic of their own, outside the TEXCOORD packing.
const SEMANTIC_STREAMS: ReadonlySet<string> = new Set(['position', 'normal', 'color', 'tangent']);

// The float4 TEXCOORDs the generated builder fills; a variant reads the first `texcoords`.
const BUILT_TEXCOORDS = 3;

// Each variant's particle shader base and how many float4 TEXCOORDs its shader reads: two for
// the effect shaders, three for VFXDecal (its box: center, size xyz, custom1.xyz).
const PARTICLE_PATHS: Partial<Record<HGRPShaderVariant, { id: string; texcoords: 2 | 3 }>> = {
  CharacterNPR: { id: 'hgrp_npr_particle_shader', texcoords: 2 },
  CharacterNPR_VFX: { id: 'hgrp_vfx_particle_shader', texcoords: 2 },
  VFXBaseV2: { id: 'hgrp_vfxbase_particle_shader', texcoords: 2 },
  VFXIce: { id: 'hgrp_vfxice_particle_shader', texcoords: 2 },
  VFXRefract: { id: 'hgrp_vfxrefract_particle_shader', texcoords: 2 },
  VFXRadialBlur: { id: 'hgrp_vfxradialblur_particle_shader', texcoords: 2 },
  VFXDitherAlpha: { id: 'hgrp_vfxditheralpha_particle_shader', texcoords: 2 },
  VFXDitherAlphaNoLighting: { id: 'hgrp_vfxditheralphanolighting_particle_shader', texcoords: 2 },
  LitEffect: { id: 'hgrp_liteffect_particle_shader', texcoords: 2 },
  VFXWater: { id: 'hgrp_vfxwater_particle_shader', texcoords: 2 },
  VFXWaterRefract: { id: 'hgrp_vfxwaterrefract_particle_shader', texcoords: 2 },
  VFXDecal: { id: 'hgrp_vfxdecal_particle_shader', texcoords: 3 },
  VFXSmoke_SixWay: { id: 'hgrp_vfxsmokesixway_particle_shader', texcoords: 2 },
};

const STREAMS_SEPARATOR = '@';
const STREAM_JOIN = '-';
const NO_STREAMS = 'none';
const STREAMS_PREFIX = 'generated/hgrp_particle_streams_';

// The streams that reach the first `texcoords` float4 TEXCOORDs, in packing order; throws on a
// stream that cannot be placed before them.
export function hgrpParticleTexcoordStreams(
  vertexStreams: readonly string[],
  texcoords: number = 2,
): HGRPParticleStream[] {
  const placed: HGRPParticleStream[] = [];
  let packed = 0;
  for (const stream of vertexStreams) {
    if (packed >= texcoords * 4) {
      break;
    }
    if (SEMANTIC_STREAMS.has(stream)) {
      continue;
    }
    if (!(stream in HGRP_PARTICLE_STREAMS)) {
      throw new Error(
        `HGRP particle streams [${vertexStreams.join(', ')}]: "${stream}" lands in TEXCOORD${Math.floor(
          packed / 4,
        )} and has no known width or source`,
      );
    }
    placed.push(stream as HGRPParticleStream);
    packed += HGRP_PARTICLE_STREAMS[stream as HGRPParticleStream].components;
  }
  return placed;
}

function particlePath(variant: HGRPShaderVariant): { id: string; texcoords: 2 | 3 } {
  const path = PARTICLE_PATHS[variant];
  if (!path) {
    throw new Error(`HGRP ${variant} materials have no particle path`);
  }
  return path;
}

export function hgrpParticleShaderBase(variant: HGRPShaderVariant): string {
  return particlePath(variant).id;
}

// The variant a preset's shader path (`HGRP/Effect/VFXBaseV2`) names, when that variant has a
// particle path; undefined for a shader a particle system cannot draw with yet.
export function hgrpParticleVariantForShader(shaderPath: string): HGRPShaderVariant | undefined {
  const name = hgrpShaderVariantName(shaderPath);
  return name in PARTICLE_PATHS ? (name as HGRPShaderVariant) : undefined;
}

function streamsToken(streams: readonly HGRPParticleStream[]): string {
  return streams.length ? streams.join(STREAM_JOIN) : NO_STREAMS;
}

// Shader id of a particle draw of an HGRP material, from the material's permutation id and its
// renderer's vertex streams.
export function hgrpParticleShaderId(
  materialShaderId: string,
  vertexStreams: readonly string[],
): string {
  const permutation = hgrpPermutationForShaderId(materialShaderId);
  const path = particlePath(permutation.variant);
  return (
    path.id +
    STREAMS_SEPARATOR +
    streamsToken(hgrpParticleTexcoordStreams(vertexStreams, path.texcoords)) +
    hgrpPermutationSuffix(permutation.enabled)
  );
}

export interface HGRPParticleShader {
  permutation: HGRPPermutation;
  streams: HGRPParticleStream[];
}

function parseStreamsToken(
  token: string,
  shaderId: string,
  texcoords: number,
): HGRPParticleStream[] {
  const streams =
    token === NO_STREAMS ? [] : hgrpParticleTexcoordStreams(token.split(STREAM_JOIN), texcoords);
  if (streamsToken(streams) !== token) {
    throw new Error(
      `HGRP particle shader id ${shaderId}: "${token}" is not a canonical stream list`,
    );
  }
  return streams;
}

// Inverse of hgrpParticleShaderId; undefined when the id is not a particle id, throws when it
// is a malformed one.
export function hgrpParticleShaderForId(shaderId: string): HGRPParticleShader | undefined {
  const { base, enabled } = hgrpSplitShaderId(shaderId);
  const at = base.indexOf(STREAMS_SEPARATOR);
  if (at < 0) {
    return undefined;
  }
  const particleBase = base.slice(0, at);
  const variant = (Object.keys(PARTICLE_PATHS) as HGRPShaderVariant[]).find(
    (candidate) => PARTICLE_PATHS[candidate]!.id === particleBase,
  );
  if (!variant) {
    throw new Error(`Unknown HGRP particle shader id: ${shaderId}`);
  }
  const streams = parseStreamsToken(base.slice(at + 1), shaderId, particlePath(variant).texcoords);
  return { permutation: hgrpPermutation(variant, enabled), streams };
}

// Fragment path of the TEXCOORD builder for one stream layout.
export function hgrpParticleStreamsFragment(streams: readonly HGRPParticleStream[]): string {
  return `${STREAMS_PREFIX}${streamsToken(streams)}.wgsl`;
}

// `hgrp_particle_texcoords(input, particle)`: TEXCOORD0..2 as the material's shader reads them.
function particleStreamsWgsl(streams: readonly HGRPParticleStream[]): string {
  const components: string[] = [];
  for (const stream of streams) {
    const { components: count, source } = HGRP_PARTICLE_STREAMS[stream];
    for (let i = 0; i < count; i++) {
      components.push(count === 1 ? source : `${source}.${'xyzw'[i]}`);
    }
  }
  const read = Array.from({ length: BUILT_TEXCOORDS * 4 }, (_, i) =>
    i < components.length ? components[i] : i % 4 === 3 ? '1.0' : '0.0',
  );
  return [
    `// Generated by render/material/particle.ts for the streams [${streams.join(', ')}].`,
    'struct HGRPParticleTexcoords {',
    '    texcoord0: vec4<f32>,',
    '    texcoord1: vec4<f32>,',
    '    texcoord2: vec4<f32>,',
    '}',
    '',
    'fn hgrp_particle_texcoords(input: ParticleVertexInput, particle: ParticleVertex) -> HGRPParticleTexcoords {',
    '    var out: HGRPParticleTexcoords;',
    `    out.texcoord0 = vec4<f32>(${read.slice(0, 4).join(', ')});`,
    `    out.texcoord1 = vec4<f32>(${read.slice(4, 8).join(', ')});`,
    `    out.texcoord2 = vec4<f32>(${read.slice(8).join(', ')});`,
    '    return out;',
    '}',
    '',
  ].join('\n');
}

export function hgrpParticleGeneratedFragment(path: string): string | undefined {
  if (!path.startsWith(STREAMS_PREFIX) || !path.endsWith('.wgsl')) {
    return undefined;
  }
  const token = path.slice(STREAMS_PREFIX.length, -'.wgsl'.length);
  // A token lists only the streams its variant reads, so reading it for the widest variant
  // places every one of them
  return particleStreamsWgsl(parseStreamsToken(token, path, BUILT_TEXCOORDS));
}
