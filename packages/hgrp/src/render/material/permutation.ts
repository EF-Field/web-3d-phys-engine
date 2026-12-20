import type { HGRPShaderVariant } from './descriptor';
import {
  HGRP_SUBSYSTEMS,
  HGRPSubsystem,
  hgrpSubsystem,
  HGRPSubsystemId,
  hgrpSubsystemTextures,
} from './subsystems';
import { HGRP_TEXTURE_SLOTS_BY_VARIANT, hgrpVariantSlot } from './textures';

// A PERMUTATION is a variant plus the static subsystems a material enables. It is resolved once
// from the preset (descriptor.ts) and serialized into the material's customShaderId, which is
// how it reaches the semantic pipeline key, the pipeline layout and the shader module factory:
//
//   hgrp_skin_shader+ramp+shadowLut+normal
//
// Base id = the variant's shader id; suffix = enabled subsystem ids in declaration order. The
// id is canonical (one spelling per permutation) so equal permutations share one compiled
// module and one pipeline; parsing rejects any other spelling. Permutations are never
// enumerated up front — only the ones the loaded materials resolve to exist (Unity's
// shader_feature, never multi_compile; learnings shader-feature-gating.md §2.1).

export const HGRP_SHADER_ID_BY_VARIANT = {
  CharacterNPR: 'hgrp_npr_shader',
  CharacterNPR_Skin: 'hgrp_skin_shader',
  CharacterNPR_Hair: 'hgrp_hair_shader',
  CharacterNPR_Eye: 'hgrp_eye_shader',
  CharacterNPR_VFX: 'hgrp_vfx_shader',
  CharacterNPR_OverlayShadow: 'hgrp_overlay_shadow_shader',
  VFXBaseV2: 'hgrp_vfxbase_shader',
  VFXIce: 'hgrp_vfxice_shader',
  VFXRefract: 'hgrp_vfxrefract_shader',
  VFXDitherAlpha: 'hgrp_vfxditheralpha_shader',
  VFXDitherAlphaNoLighting: 'hgrp_vfxditheralphanolighting_shader',
  LitEffect: 'hgrp_liteffect_shader',
  VFXWater: 'hgrp_vfxwater_shader',
  VFXRadialBlur: 'hgrp_vfxradialblur_shader',
  VFXAdvance: 'hgrp_vfxadvance_shader',
  VFXCaptureMesh: 'hgrp_vfxcapturemesh_shader',
  VFXCharacterOutline: 'hgrp_vfxcharacteroutline_shader',
  VFXCharacterGrowing: 'hgrp_vfxcharactergrowing_shader',
  VFXDecal: 'hgrp_vfxdecal_shader',
  FogSimple: 'hgrp_fogsimple_shader',
  VFXFakeVolumeFog: 'hgrp_vfxfakevolumefog_shader',
  VFXSmoke_SixWay: 'hgrp_vfxsmokesixway_shader',
  Leaf: 'hgrp_leaf_shader',
} as const satisfies Record<HGRPShaderVariant, string>;

// Base shader id of a variant (the all-off permutation).
export type HGRPShaderId = (typeof HGRP_SHADER_ID_BY_VARIANT)[HGRPShaderVariant];

// Any material permutation id: a base id, optionally suffixed with enabled subsystems.
export type HGRPPermutationShaderId = HGRPShaderId | `${HGRPShaderId}+${string}`;

const SUBSYSTEM_SEPARATOR = '+';

export interface HGRPPermutation {
  variant: HGRPShaderVariant;
  // Enabled static subsystems, in HGRP_SUBSYSTEMS declaration order.
  enabled: readonly HGRPSubsystemId[];
}

// Shaders drawn by another shader's variant: their passes compile the same code under every
// keyword they share with it. The keywords only they declare are listed; a material that
// enables one is drawn without that feature (descriptor.ts warns).
export const HGRP_SHADER_ALIASES: Readonly<
  Record<string, { variant: HGRPShaderVariant; unimplementedKeywords: readonly string[] }>
> = {
  VFXWaterDitherAlpha: {
    variant: 'VFXDitherAlpha',
    unimplementedKeywords: ['_SUBSURFACE', '_USE_SEQUENCE_FRAME_NORMAL', '_USE_SEQUENCE_FRAME_MV'],
  },
};

// The variant name a preset's shader path resolves to (`HGRP/Effect/VFXBaseV2` -> VFXBaseV2),
// through HGRP_SHADER_ALIASES; whether the family implements it is the caller's lookup.
export function hgrpShaderVariantName(shaderPath: string): string {
  const name = shaderPath.split('/').pop() ?? '';
  return HGRP_SHADER_ALIASES[name]?.variant ?? name;
}

export function hgrpVariantForShaderId(shaderId: string): HGRPShaderVariant | undefined {
  return (Object.keys(HGRP_SHADER_ID_BY_VARIANT) as HGRPShaderVariant[]).find(
    (variant) => HGRP_SHADER_ID_BY_VARIANT[variant] === shaderId,
  );
}

// The whole family shares the glTF-converted vertex layout; pipeline code gates the fixed glTF
// vertex buffer layout on this predicate instead of enumerating variant shader ids.
export function isHGRPShaderId(shaderId: string | undefined): boolean {
  return !!shaderId && shaderId.startsWith('hgrp_');
}

export const HGRP_STATIC_SUBSYSTEMS: readonly HGRPSubsystem[] = HGRP_SUBSYSTEMS.filter(
  (subsystem) => subsystem.tier === 'static',
);

// A static subsystem applies to a variant when the variant's slot table binds every texture it
// consumes and, when it names them, the variant is one of its shaders. A subsystem whose slot no variant table
// lists — outline, whose mask lives in the outline pass's private layout — applies nowhere and
// therefore never enters a permutation: it only routes draw lists.
export function hgrpSubsystemAppliesTo(
  subsystem: HGRPSubsystem,
  variant: HGRPShaderVariant,
): boolean {
  if (subsystem.tier !== 'static') {
    return false;
  }
  if (subsystem.shaders && !subsystem.shaders.includes(variant)) {
    return false;
  }
  const slots = HGRP_TEXTURE_SLOTS_BY_VARIANT[variant];
  return hgrpSubsystemTextures(subsystem, variant).every((slot) => slots.includes(slot));
}

export function hgrpApplicableSubsystems(variant: HGRPShaderVariant): HGRPSubsystem[] {
  return HGRP_STATIC_SUBSYSTEMS.filter((subsystem) => hgrpSubsystemAppliesTo(subsystem, variant));
}

/**
 * Whether a draw-list subsystem's gate is on for a material: the material's shader must carry
 * the pass that reads the gate (subsystems.ts `drawList.variants`) and the preset must set it.
 * The one place the draw lists and the calibration GUI ask, so a gate never routes a material
 * into a pass its shader does not have.
 */
export function hgrpDrawListGateOn(
  material: { variant: HGRPShaderVariant; floats: Record<string, number> },
  id: HGRPSubsystemId,
): boolean {
  const subsystem = hgrpSubsystem(id);
  if (!subsystem.drawList || !subsystem.gate) {
    throw new Error(`HGRP contract: ${id} is not a draw-list subsystem`);
  }
  return (
    subsystem.drawList.variants.includes(material.variant) && material.floats[subsystem.gate] === 1
  );
}

// The slots a subsystem samples on a variant that a material neither supplies nor has a
// stand-in for (textures.ts `unset`).
export function hgrpSubsystemMissingTextures(
  subsystem: HGRPSubsystem,
  variant: HGRPShaderVariant,
  textures: Record<string, string>,
): string[] {
  return hgrpSubsystemTextures(subsystem, variant).filter(
    (slot) => textures[slot] === undefined && hgrpVariantSlot(variant, slot).unset === undefined,
  );
}

// A gate that is on while the preset lacks a texture the subsystem samples and the slot declares
// no stand-in (textures.ts `unset`). The subsystem stays off — sampling a placeholder would
// silently shade with white — and the caller reports it, so the gap is visible instead of being
// absorbed by a default texture.
export interface HGRPDroppedSubsystem {
  subsystem: HGRPSubsystemId;
  gate: string;
  missing: string[];
}

export interface HGRPPermutationResolution {
  permutation: HGRPPermutation;
  dropped: HGRPDroppedSubsystem[];
}

// Whether a material switches a static subsystem on: its gate float is 1, or the material's
// shader keywords name the subsystem's keyword.
export function hgrpSubsystemSwitchedOn(
  subsystem: HGRPSubsystem,
  floats: Record<string, number>,
  keywords: readonly string[],
): boolean {
  return (
    (subsystem.gate !== undefined && floats[subsystem.gate] === 1) ||
    (subsystem.keyword !== undefined && keywords.includes(subsystem.keyword))
  );
}

// Resolve a material's permutation from its preset values: a static subsystem that applies to
// the variant is enabled when it is switched on and every texture it consumes is present or
// has a declared stand-in, unless a subsystem that supersedes it on the variant is enabled.
export function hgrpResolvePermutation(
  variant: HGRPShaderVariant,
  floats: Record<string, number>,
  textures: Record<string, string>,
  keywords: readonly string[] = [],
): HGRPPermutationResolution {
  const enabled: HGRPSubsystemId[] = [];
  const dropped: HGRPDroppedSubsystem[] = [];
  for (const subsystem of hgrpApplicableSubsystems(variant)) {
    if (!hgrpSubsystemSwitchedOn(subsystem, floats, keywords)) {
      continue;
    }
    if (subsystem.depthPassesOnly && floats._SurfaceType === 1) {
      continue;
    }
    const missing = hgrpSubsystemMissingTextures(subsystem, variant, textures);
    if (missing.length > 0) {
      dropped.push({
        subsystem: subsystem.id,
        gate: subsystem.gate ?? subsystem.keyword!,
        missing,
      });
    } else {
      enabled.push(subsystem.id);
    }
  }
  const superseded = (id: HGRPSubsystemId) => {
    const by = hgrpSubsystem(id).variants?.[variant]?.supersededBy;
    return by !== undefined && enabled.includes(by);
  };
  return {
    permutation: { variant, enabled: enabled.filter((id) => !superseded(id)) },
    dropped: dropped.filter((entry) => !superseded(entry.subsystem)),
  };
}

export function hgrpPermutationSuffix(enabled: readonly HGRPSubsystemId[]): string {
  return enabled.map((id) => SUBSYSTEM_SEPARATOR + id).join('');
}

export function hgrpPermutationShaderId(permutation: HGRPPermutation): HGRPPermutationShaderId {
  return `${HGRP_SHADER_ID_BY_VARIANT[permutation.variant]}${hgrpPermutationSuffix(
    permutation.enabled,
  )}` as HGRPPermutationShaderId;
}

// Split any HGRP shader id (material or pass) into its base id and enabled subsystems. The
// suffix must be canonical: known static subsystem ids in declaration order, none repeated.
export function hgrpSplitShaderId(shaderId: string): {
  base: string;
  enabled: HGRPSubsystemId[];
} {
  const [base, ...tokens] = shaderId.split(SUBSYSTEM_SEPARATOR);
  const enabled: HGRPSubsystemId[] = [];
  let cursor = -1;
  for (const token of tokens) {
    const index = HGRP_STATIC_SUBSYSTEMS.findIndex((subsystem) => subsystem.id === token);
    if (index < 0) {
      throw new Error(`HGRP shader id ${shaderId}: "${token}" is not a static subsystem`);
    }
    if (index <= cursor) {
      throw new Error(
        `HGRP shader id ${shaderId}: subsystems must follow declaration order without repeats`,
      );
    }
    cursor = index;
    enabled.push(HGRP_STATIC_SUBSYSTEMS[index].id);
  }
  return { base, enabled };
}

// Check that every enabled subsystem applies to the variant; returns the permutation.
export function hgrpPermutation(
  variant: HGRPShaderVariant,
  enabled: readonly HGRPSubsystemId[],
): HGRPPermutation {
  for (const id of enabled) {
    const subsystem = HGRP_STATIC_SUBSYSTEMS.find((candidate) => candidate.id === id);
    if (!subsystem || !hgrpSubsystemAppliesTo(subsystem, variant)) {
      throw new Error(`HGRP contract: subsystem ${id} does not apply to ${variant}`);
    }
  }
  return { variant, enabled };
}

// Inverse of hgrpPermutationShaderId; throws on anything that is not a canonical material id.
export function hgrpPermutationForShaderId(shaderId: string): HGRPPermutation {
  const { base, enabled } = hgrpSplitShaderId(shaderId);
  const variant = hgrpVariantForShaderId(base);
  if (!variant) {
    throw new Error(`Unknown HGRP material shader id: ${shaderId}`);
  }
  return hgrpPermutation(variant, enabled);
}

export function hgrpPermutationEnables(
  permutation: HGRPPermutation,
  subsystem: HGRPSubsystemId,
): boolean {
  return permutation.enabled.includes(subsystem);
}
