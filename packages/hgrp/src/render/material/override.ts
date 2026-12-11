import type { RenderMaterialOverride } from '@renderer/frame/types';
import {
  HGRP_PASS_STATE_FLOAT_KEYS,
  HGRP_TRANSPARENT_DEPTH_ONLY_SHADER_ID,
  HGRPMaterialDescriptor,
  hgrpApplyBlendModePreset,
  hgrpPassState,
} from './descriptor';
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

// Perceptual HDR fade curve: HDR emissive materials use a two-piece perceptual fade curve
// so bright emissive effects fade smoothly rather than popping out late.
export function hgrpCurvedMaterialAlpha(a: number, material: unknown): number {
  if (a <= 0) return 0;
  if (a >= 1) return 1;
  const desc = material as {
    variant?: string;
    floats?: Record<string, number>;
    colors?: Record<string, readonly number[]>;
  } | null;
  if (!desc || desc.variant !== 'VFXBaseV2') return a;
  const floats = desc.floats ?? {};
  const colors = desc.colors ?? {};
  const tc = colors._TintColor ?? [1, 1, 1, 1];
  const gray = (c: readonly number[]) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
  let val = gray(tc) * (floats._TintColorIntensity ?? 1);
  if ((floats._UseBlend ?? 0) === 1) {
    val += gray(colors._BlendTint ?? [1, 1, 1, 1]);
  }
  const expThresh = floats._ExpThreshold ?? 1;
  const expInt = floats._ExpIntensity ?? 0;
  const intensity = Math.max(Math.max(val - expThresh, 0) * expInt + val, 1);
  if (intensity <= 1 + 1e-5) return a;
  const k = 0.5 / Math.pow(intensity, 1 / 2.2);
  if (a <= 0.5) return k * Math.min(1, Math.max(0, 2 * a));
  return (2 - 4 * k) * a * a + (4 * k - 1) * a;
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
  for (const key of HGRP_PASS_STATE_FLOAT_KEYS) {
    floatKeys.add(key);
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
  if (override.mainTexST) {
    const mainStKey = colorParams.has('_MainTex_ST')
      ? '_MainTex_ST'
      : colorParams.has('_BaseMap_ST')
        ? '_BaseMap_ST'
        : undefined;
    if (mainStKey && !(mainStKey in override.vectors)) {
      colors[mainStKey] = storedVector(colorParams.get(mainStKey), override.mainTexST);
    }
  }
  const textures: Record<string, string> = { ...base.textures };
  for (const [slot, url] of Object.entries(override.textures)) {
    const assetId = textureAssetId(url);
    if (assetId !== undefined) {
      textures[slot] = assetId;
    }
  }
  const floats = { ...base.floats, ...override.floats };
  // If an entity VFX animates _BlendMode without specifying _SrcBlend/_DstBlend explicitly,
  // update the blend factors to match Unity's shader GUI before resolving pass state.
  if (
    '_BlendMode' in override.floats &&
    !('_SrcBlend' in override.floats) &&
    !('_DstBlend' in override.floats)
  ) {
    hgrpApplyBlendModePreset(base.variant, floats);
  }
  if (override.alphaScale !== undefined && override.alphaScale < 0.9999) {
    const effectiveAlpha = hgrpCurvedMaterialAlpha(override.alphaScale, base);
    const alphaFloatKey = floatKeys.has('_TintColorAlpha')
      ? '_TintColorAlpha'
      : floatKeys.has('_VFXColorAlpha')
        ? '_VFXColorAlpha'
        : floatKeys.has('_Alpha')
          ? '_Alpha'
          : undefined;
    if (alphaFloatKey) {
      floats[alphaFloatKey] = (floats[alphaFloatKey] ?? base.floats[alphaFloatKey] ?? 1) * effectiveAlpha;
    } else {
      const alphaColorKey = colorParams.has('_TintColor')
        ? '_TintColor'
        : colorParams.has('_BaseColor')
          ? '_BaseColor'
          : undefined;
      if (alphaColorKey) {
        const cur = colors[alphaColorKey] ?? colorParams.get(alphaColorKey)!.default;
        colors[alphaColorKey] = [cur[0], cur[1], cur[2], cur[3] * effectiveAlpha];
      }
    }
  }
  // Map screen-door ditherAlpha onto variants with native dither/coverage thresholds, and
  // leave variants without a dither threshold property unaffected so they fall back gracefully.
  if (override.ditherAlpha !== undefined && override.ditherAlpha < 0.9999) {
    const dither = Math.max(0, Math.min(1, override.ditherAlpha));
    if (floatKeys.has('_DitherTransparentAlpha')) {
      floats._DitherTransparentAlpha = dither;
    } else if (
      base.variant === 'VFXDitherAlpha' ||
      base.variant === 'VFXDitherAlphaNoLighting'
    ) {
      floats._TintColorAlpha = (floats._TintColorAlpha ?? base.floats._TintColorAlpha ?? 1) * dither;
    }
  }
  const materialKeywords = [...new Set([...(base.keywords ?? []), ...override.keywords])];
  const { permutation, dropped } = hgrpResolvePermutation(
    base.variant,
    floats,
    textures,
    materialKeywords,
  );
  const furPrepassed =
    permutation.enabled.includes('fur') && hgrpPassState(base.variant, floats).alphaMode !== 'blend';
  const passState = hgrpPassState(base.variant, floats, {
    isDepthOnly: base.colorWrite === false,
    furPrepassed,
  });

  return {
    material: {
      ...base,
      materialKey,
      floats,
      colors,
      textures,
      alphaMode: passState.alphaMode,
      alphaCutoff: passState.alphaCutoff,
      cullMode: passState.cullMode,
      blendMode: passState.blendMode,
      depthWrite: passState.depthWrite,
      depthCompare: passState.depthCompare,
      ...(override.renderQueue !== undefined ? { renderQueue: override.renderQueue } : {}),
      keywords: materialKeywords,
      permutation,
      customShaderId:
        base.colorWrite === false
          ? HGRP_TRANSPARENT_DEPTH_ONLY_SHADER_ID
          : hgrpPermutationShaderId(permutation),
    },
    unknown,
    dropped,
  };
}
