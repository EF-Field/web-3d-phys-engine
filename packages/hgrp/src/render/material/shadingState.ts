import type { GLTFModel, GLTFPrimitiveMaterial } from '@renderer/assets/GltfModel';
import {
  type HGRPCharacterFlags,
  type HGRPMaterialDescriptor,
  hgrpRefreshPermutation,
} from './descriptor';
import { HGRP_SHADING_SCHEMA_VERSION, HGRP_TUNABLE_COLORS, HGRP_TUNABLE_FLOATS } from './gui';

// A calibration state: every tunable of a model's HGRP materials, by material name, as the
// calibration GUI edits them. It is what a session saves, exports and resets to.

export interface HGRPShadingState {
  schemaVersion: number;
  materials: Record<
    string,
    {
      floats: Record<string, number>;
      colors: Record<string, number[]>;
    }
  >;
}

/**
 * The model's HGRP materials, one per material key, by name; with `drawn`, only those of the mesh
 * instances it holds for.
 */
export function hgrpMaterialsOf(
  model: GLTFModel,
  drawn?: (instance: number, material: GLTFPrimitiveMaterial) => boolean,
): HGRPMaterialDescriptor[] {
  const byKey = new Map<string, HGRPMaterialDescriptor>();
  const meshes = drawn
    ? model.instances.map(({ meshIndex }, instance) => ({
        mesh: model.meshes[meshIndex],
        instance,
      }))
    : model.meshes.map((mesh) => ({ mesh, instance: -1 }));
  for (const { mesh, instance } of meshes) {
    for (const primitive of mesh.primitives) {
      const material = primitive.material;
      if (material?.materialType === 'hgrp' && (!drawn || drawn(instance, material))) {
        byKey.set(material.materialKey, material as HGRPMaterialDescriptor);
      }
    }
  }
  return [...byKey.values()].sort((a, b) =>
    a.materialName < b.materialName ? -1 : a.materialName > b.materialName ? 1 : 0,
  );
}

/** Every tunable of `materials` as the shader sees it now: a set value, else its default. */
export function snapshotHGRPShading(
  materials: readonly HGRPMaterialDescriptor[],
): HGRPShadingState {
  const state: HGRPShadingState = { schemaVersion: HGRP_SHADING_SCHEMA_VERSION, materials: {} };
  for (const material of materials) {
    const floats: Record<string, number> = {};
    const colors: Record<string, number[]> = {};
    for (const def of HGRP_TUNABLE_FLOATS) {
      floats[def.key] = material.floats[def.key] ?? def.default;
    }
    for (const def of HGRP_TUNABLE_COLORS) {
      colors[def.key] = [...(material.colors[def.key] ?? def.default)];
    }
    state.materials[material.materialName] = { floats, colors };
  }
  return state;
}

/**
 * Writes `state` onto the materials it names. Keys that are not tunables, and values of the
 * wrong shape, are skipped: a state may come from a file. A gate change re-resolves the
 * material's permutation.
 */
export function applyHGRPShading(
  materials: readonly HGRPMaterialDescriptor[],
  state: HGRPShadingState,
): void {
  if (!state || typeof state !== 'object' || typeof state.materials !== 'object') {
    console.warn('[hgrp] shading state has no materials object, skipped');
    return;
  }
  const byName = new Map(materials.map((material) => [material.materialName, material]));
  const floatKeys = new Set(HGRP_TUNABLE_FLOATS.map((def) => def.key));
  const colorKeys = new Set(HGRP_TUNABLE_COLORS.map((def) => def.key));
  for (const [materialName, override] of Object.entries(state.materials)) {
    const material = byName.get(materialName);
    if (!material) continue;
    for (const [key, value] of Object.entries(override.floats ?? {})) {
      if (!floatKeys.has(key) || typeof value !== 'number' || !Number.isFinite(value)) continue;
      material.floats[key] = value;
    }
    hgrpRefreshPermutation(material);
    for (const [key, value] of Object.entries(override.colors ?? {})) {
      if (!colorKeys.has(key) || !Array.isArray(value) || value.length !== 4) continue;
      material.colors[key] = [value[0], value[1], value[2], value[3]];
    }
  }
}

/** Whether `current` differs from `baseline` in any value `baseline` holds. */
export function hgrpShadingDiffers(baseline: HGRPShadingState, current: HGRPShadingState): boolean {
  for (const [materialName, before] of Object.entries(baseline.materials)) {
    const after = current.materials[materialName];
    if (!after) continue;
    for (const [key, value] of Object.entries(before.floats)) {
      if (after.floats[key] !== value) return true;
    }
    for (const [key, value] of Object.entries(before.colors)) {
      if (after.colors[key]?.some((c, i) => c !== value[i])) return true;
    }
  }
  return false;
}

/** The materials an optional layer flag gates, by flag. */
export function hgrpGatedLayers(
  materials: readonly HGRPMaterialDescriptor[],
): [keyof HGRPCharacterFlags, HGRPMaterialDescriptor[]][] {
  const gated = new Map<keyof HGRPCharacterFlags, HGRPMaterialDescriptor[]>();
  for (const material of materials) {
    if (!material.gate) continue;
    const group = gated.get(material.gate) ?? [];
    group.push(material);
    gated.set(material.gate, group);
  }
  return [...gated.entries()];
}

/** Switches the model's optional layer `gate` on or off (HGRPCharacterFlags). */
export function setHGRPGateEnabled(
  model: GLTFModel,
  gate: keyof HGRPCharacterFlags,
  on: boolean,
): void {
  for (const material of hgrpMaterialsOf(model)) {
    if (material.gate === gate) material.enabled = on;
  }
}
