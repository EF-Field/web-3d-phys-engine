import { MeshRenderComponent } from '@ecs/components/rendering/render/MeshRenderComponent';
import type { World } from '@ecs/core/ecs/World';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { AssetLoader } from '@renderer/webGPU/core/AssetLoader';
import type { WuwaMaterialDescriptor } from '@wuwa/render/material/descriptor';
import {
  WUWA_MATERIAL_PARAMS,
  WUWA_OUTLINE_PARAMS,
  type WuwaParam,
  type WuwaParamValues,
} from '@wuwa/render/material/params';
import { createStore } from 'zustand/vanilla';
import {
  downloadJson,
  forgetStored,
  openJson,
  readStored,
  writeStored,
} from '../workbench/overrides';

// The inspector's hold on a wuwa character's materials: the ones it is drawn with, what of each
// the user may tune, and what was tuned. The binder rewrites a material's params every frame, so
// a value written into a descriptor shows on the next.

// The stage registers a character's model and labels its entity under this id
const assetIdOf = (id: string) => `wuwa_${id}`;

/**
 * The materials character `id` is drawn with, by name: its model's own, or the swap's where the
 * entity draws one in their place. Slots the family draws nowhere are left out.
 */
export function wuwaDrawnMaterials(world: World, id: string): WuwaMaterialDescriptor[] {
  const assetId = assetIdOf(id);
  const model = AssetLoader.getAssetData<'gltf'>(assetId) as GLTFModel | undefined;
  if (!model) return [];
  const render = world
    .getEntitiesWithComponents([MeshRenderComponent])
    .find((entity) => entity.getLabel() === assetId)
    ?.tryGetComponent(MeshRenderComponent);
  const byKey = new Map<string, WuwaMaterialDescriptor>();
  for (const mesh of model.meshes) {
    for (const primitive of mesh.primitives) {
      const material = render ? render.materialOf(primitive.material) : primitive.material;
      if (material.materialType === 'wuwa' && !material.hidden) {
        byKey.set(material.materialKey, material);
      }
    }
  }
  return [...byKey.values()].sort((a, b) => a.materialName.localeCompare(b.materialName));
}

/** A field of a material block the user tunes, under the cooked value's UE name. */
export interface WuwaTunable {
  field: string;
  label: string;
  kind: 'switch' | 'scalar' | 'color';
}

// Only what the cooked material carries: a value its base material lacks means nothing there
function tunablesOf(
  table: Readonly<Record<string, WuwaParam>>,
  values: WuwaParamValues,
): WuwaTunable[] {
  return Object.entries(table).flatMap(([field, { source }]): WuwaTunable[] => {
    if (!(field in values)) return [];
    if ('scalar' in source) return [{ field, label: source.scalar, kind: 'scalar' }];
    if ('vector' in source) return [{ field, label: source.vector, kind: 'color' }];
    if ('switch' in source) return [{ field, label: source.switch, kind: 'switch' }];
    return [];
  });
}

export function wuwaMaterialTunables(material: WuwaMaterialDescriptor): WuwaTunable[] {
  return tunablesOf(WUWA_MATERIAL_PARAMS, material.params);
}

export function wuwaOutlineTunables(material: WuwaMaterialDescriptor): WuwaTunable[] {
  return material.outline ? tunablesOf(WUWA_OUTLINE_PARAMS, material.outline.params) : [];
}

/** What of a material's blocks the user tunes, by material key. */
type WuwaShadingState = Record<string, { params: WuwaParamValues; outline?: WuwaParamValues }>;

const copyValues = (values: WuwaParamValues): WuwaParamValues =>
  Object.fromEntries(
    Object.entries(values).map(([field, value]) => [
      field,
      typeof value === 'number' ? value : [...value],
    ]),
  );

function snapshot(materials: readonly WuwaMaterialDescriptor[]): WuwaShadingState {
  return Object.fromEntries(
    materials.map((material) => [
      material.materialKey,
      {
        params: copyValues(material.params),
        outline: material.outline && copyValues(material.outline.params),
      },
    ]),
  );
}

// Writes the fields `state` holds into the blocks, never a field the cooked block lacks
function apply(materials: readonly WuwaMaterialDescriptor[], state: WuwaShadingState): void {
  const into = (target: WuwaParamValues, source: WuwaParamValues | undefined) => {
    for (const [field, value] of Object.entries(source ?? {})) {
      if (field in target) target[field] = typeof value === 'number' ? value : [...value];
    }
  };
  for (const material of materials) {
    const entry = state[material.materialKey];
    if (!entry) continue;
    into(material.params, entry.params);
    if (material.outline) into(material.outline.params, entry.outline);
  }
}

const sameValue = (a: number | readonly number[], b: number | readonly number[] | undefined) =>
  typeof a === 'number'
    ? a === b
    : Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);

const sameValues = (a: WuwaParamValues, b: WuwaParamValues | undefined) =>
  Object.entries(a).every(([field, value]) => sameValue(value, b?.[field]));

// The cooked values of every material seen, by material key
const pristine = new Map<string, { params: WuwaParamValues; outline?: WuwaParamValues }>();

const storageKey = (id: string) => `wuwa-shading-${assetIdOf(id)}`;

/**
 * Remembers the cooked values of the materials not seen before, then puts on them what was saved
 * for the character: a swap's materials meet their saved values when they are first drawn.
 */
export function ensureWuwaBaseline(id: string, materials: readonly WuwaMaterialDescriptor[]): void {
  const unseen = materials.filter((material) => !pristine.has(material.materialKey));
  if (unseen.length === 0) return;
  for (const [key, entry] of Object.entries(snapshot(unseen))) pristine.set(key, entry);
  const stored = readStored<WuwaShadingState>(storageKey(id));
  if (stored) apply(unseen, stored);
}

export function wuwaMaterialDiffers(material: WuwaMaterialDescriptor): boolean {
  const cooked = pristine.get(material.materialKey);
  if (!cooked) return false;
  return (
    !sameValues(material.params, cooked.params) ||
    (material.outline !== undefined && !sameValues(material.outline.params, cooked.outline))
  );
}

/** How many edits the materials have taken: the tab's badges are recomputed on each. */
export const wuwaMaterialEdits = createStore<{ edits: number }>()(() => ({ edits: 0 }));

export function countWuwaMaterialEdit(): void {
  wuwaMaterialEdits.setState((state) => ({ edits: state.edits + 1 }));
}

export function saveWuwaMaterials(id: string, materials: readonly WuwaMaterialDescriptor[]): void {
  writeStored(storageKey(id), snapshot(materials));
  countWuwaMaterialEdit();
}

export function resetWuwaMaterials(id: string, materials: readonly WuwaMaterialDescriptor[]): void {
  forgetStored(storageKey(id));
  apply(materials, Object.fromEntries(pristine));
  countWuwaMaterialEdit();
}

export function exportWuwaMaterials(
  id: string,
  materials: readonly WuwaMaterialDescriptor[],
): void {
  downloadJson(`${assetIdOf(id)}-shading.json`, snapshot(materials));
}

export function importWuwaMaterials(materials: readonly WuwaMaterialDescriptor[]): void {
  openJson<WuwaShadingState>((state) => {
    apply(materials, state);
    countWuwaMaterialEdit();
  });
}
