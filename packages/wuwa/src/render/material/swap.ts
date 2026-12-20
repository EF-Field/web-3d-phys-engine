import type {
  WuwaMaterialSwap,
  WuwaPreset,
  WuwaPresetMaterial,
  WuwaSwapTarget,
} from '../../formats/preset';
import { wuwaVariantOf } from './descriptor';

/** A character's materials as they are while a swap holds. */
export interface WuwaSwappedPreset {
  // The character's preset with the swap's slots in place
  preset: WuwaPreset;
  // The main slots (glb materials) whose material changes: their section has a swapped pass, or
  // they take the bangs' shadow a swapped FS pass casts
  changed: readonly string[];
  // Slots the swap names that keep their own material, and why
  skipped: readonly { slot: string; reason: string }[];
}

function targetOf(
  preset: WuwaPreset,
  target: WuwaSwapTarget,
): WuwaPresetMaterial | { reason: string } {
  if (typeof target !== 'string' && 'external' in target) {
    return { reason: `external material ${target.external} is not cooked` };
  }
  const material =
    typeof target === 'string' ? preset.variants?.[target] : preset.materials[target.slot];
  const name = typeof target === 'string' ? `variant ${target}` : `slot ${target.slot}`;
  if (!material) return { reason: `${name} is not in preset.json` };
  // A main pass the family has no shader for would not be drawn at all: the slot is better off
  // drawn in its own material than left a hole
  if (material.kind === 'main' && !wuwaVariantOf(material)) {
    return { reason: `${name}'s base ${material.shader} is not drawn by the family` };
  }
  return material;
}

/**
 * The character's preset under `swap`: each slot it names takes the variant, or the other slot's
 * own material, in its place. A slot drawn with a shared effect material (`external`) keeps its
 * own, since the cook does not carry those, and so does one whose new main material the family
 * does not draw (wuwaVariantOf).
 */
export function wuwaSwappedPreset(preset: WuwaPreset, swap: WuwaMaterialSwap): WuwaSwappedPreset {
  const materials: Record<string, WuwaPresetMaterial> = { ...preset.materials };
  const swapped = new Set<string>();
  const skipped: { slot: string; reason: string }[] = [];
  for (const [slot, target] of Object.entries(swap.slots)) {
    const material = targetOf(preset, target);
    if ('reason' in material) {
      skipped.push({ slot, reason: material.reason });
      continue;
    }
    if (!(slot in preset.materials)) {
      skipped.push({ slot, reason: 'the character has no such slot' });
      continue;
    }
    materials[slot] = material;
    swapped.add(slot);
  }
  const castsFaceShadow = [...swapped].some((slot) => materials[slot].kind === 'faceShadow');
  const changed = preset.sections
    .filter(
      ({ passes }) =>
        passes.some((pass) => swapped.has(pass)) ||
        (castsFaceShadow && materials[passes[0]]?.state.shadingModel === 'MSM_ToonFace'),
    )
    .map(({ passes }) => passes[0]);
  return { preset: { ...preset, materials }, changed, skipped };
}
