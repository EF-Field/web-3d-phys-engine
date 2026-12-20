import type { RenderMaterialOverride } from '@renderer/frame/types';
import type { HGRPMaterialDescriptor } from './descriptor';
import { hgrpParamsStructForVariant } from './params';
import {
  hgrpApplicableSubsystems,
  HGRPDroppedSubsystem,
  hgrpPermutationShaderId,
  hgrpResolvePermutation,
} from './permutation';
import { HGRPColorParam, unityLinearToGamma } from './primitives';
import { HGRP_TEXTURE_SLOTS_BY_VARIANT } from './textures';

// A material OVERRIDE is what an entity render VFX writes on a material at run time
// (frame/types.ts RenderMaterialOverride): keywords switched on, and properties by their authored
// HLSL names — Unity's material instance / MaterialPropertyBlock writes. Applied to a
// descriptor it gives the descriptor the shader then reads: the keywords select static
// subsystems as the gates do, floats and textures replace the material's, and a vector lands in
// the color table in the space the table stores it in.

export interface HGRPOverrideResult {
  material: HGRPMaterialDescriptor;
  // Override properties and keywords this variant's contract does not read — reported, since a
  // name the renderer ignores is a feature it does not reproduce.
  unknown: string[];
  dropped: HGRPDroppedSubsystem[];
}

// The color table holds the values as Unity serializes them; an override's vectors are the
// values the shader sees (linear). An 'srgb' param is decoded when packed, so its override is
// stored encoded and decodes back to itself.
function storedVector(
  param: HGRPColorParam | undefined,
  value: readonly [number, number, number, number],
): [number, number, number, number] {
  if (param?.space !== 'srgb') {
    return [value[0], value[1], value[2], value[3]];
  }
  return [
    unityLinearToGamma(value[0]),
    unityLinearToGamma(value[1]),
    unityLinearToGamma(value[2]),
    value[3],
  ];
}

/**
 * The descriptor `base` becomes under `override`, identified by `materialKey` (its GPU
 * resources are keyed by it, so it must differ from the base's). `textureAssetId` maps an
 * override texture URL to the registered asset; undefined leaves the material's own texture.
 */
export function hgrpApplyMaterialOverride(
  base: HGRPMaterialDescriptor,
  override: RenderMaterialOverride,
  materialKey: string,
  textureAssetId: (url: string) => string | undefined,
): HGRPOverrideResult {
  const struct = hgrpParamsStructForVariant(base.variant);
  const params = struct.fields.flatMap((field) => field.params);
  const floatKeys = new Set(params.filter((p) => p.kind === 'float').map((p) => p.key));
  const colorParams = new Map(
    params.filter((p): p is HGRPColorParam => p.kind === 'color').map((p) => [p.key, p]),
  );
  const subsystems = hgrpApplicableSubsystems(base.variant);
  for (const subsystem of subsystems) {
    if (subsystem.gate) {
      floatKeys.add(subsystem.gate);
    }
  }
  const keywords = new Set(subsystems.map((subsystem) => subsystem.keyword));
  const slots = HGRP_TEXTURE_SLOTS_BY_VARIANT[base.variant];

  const unknown = [
    ...override.keywords.filter((keyword) => !keywords.has(keyword)),
    ...Object.keys(override.floats).filter((key) => !floatKeys.has(key)),
    ...Object.keys(override.vectors).filter((key) => !colorParams.has(key)),
    ...Object.keys(override.textures).filter((slot) => !slots.includes(slot)),
  ];

  const colors = { ...base.colors };
  for (const [key, value] of Object.entries(override.vectors)) {
    colors[key] = storedVector(colorParams.get(key), value);
  }
  const textures: Record<string, string> = { ...base.textures };
  for (const [slot, url] of Object.entries(override.textures)) {
    const assetId = textureAssetId(url);
    if (assetId !== undefined) {
      textures[slot] = assetId;
    }
  }
  const textureSrgb = { ...base.textureSrgb };
  for (const slot of Object.keys(override.textures)) {
    const srgb = override.textureSrgb?.[slot];
    if (srgb !== undefined) textureSrgb[slot] = srgb;
  }
  const floats = { ...base.floats, ...override.floats };
  const materialKeywords = [...new Set([...(base.keywords ?? []), ...override.keywords])];
  const { permutation, dropped } = hgrpResolvePermutation(
    base.variant,
    floats,
    textures,
    materialKeywords,
  );

  return {
    material: {
      ...base,
      materialKey,
      floats,
      colors,
      textures,
      textureSrgb,
      keywords: materialKeywords,
      permutation,
      customShaderId: hgrpPermutationShaderId(permutation),
    },
    unknown,
    dropped,
  };
}
