// The engine's entity render VFX format (`<hgrp root>/_vfx/entity/<name>.entity.json`): effects
// that change how an entity's own renderers draw rather than spawning anything — a dissolve
// keyword with its parameters on the entity's materials, or an extra material drawn over its
// meshes. Cooked offline from the asset set's EntityVFX assets by hgrp-cook vfx-entity.
//
// The format keeps the source data fields, not property writes: which shader property a
// field drives, and when, is the controller's logic and lives in one place (ecs
// systems/rendering/entityVfx). Curves are sampled over their schedule [0, 1] like the
// particle curves (VfxCurve); directions are in the engine frame (x mirrored, see types.ts);
// colors are the raw values the effect hands the shader (Vector4 writes, never decoded).

import type { VfxCurve, Vec3 } from './types';

export type Vec4 = [number, number, number, number];

// EntityVFXRendererType: the category a renderer of the entity belongs to. A renderer the
// entity's asset does not classify is Normal.
export const ENTITY_VFX_RENDERER_NORMAL = 0;
// EntityVFXRendererMask: bit i selects renderer type i; -1 selects every renderer
export const ENTITY_VFX_RENDERER_MASK_ALL = -1;

// The vertical-cutoff plane: a renderer is cut along `direction` between two positions, which
// are either the extent of the entity's renderer bounds along it (autoBounds) or the entity's
// origin and `absoluteBounds` past it.
export interface EntityVfxCutoff {
  autoBounds: boolean;
  absoluteBounds: number;
  // Rotated (and scaled) by the entity's transform before use
  localDirection: boolean;
  direction: Vec3;
}

interface EntityVfxBase {
  name: string;
  // EntityVFXPriorityType: hidden while the entity's priority filter is above it
  priority: number;
  rendererMask: number;
  useScaledTime: boolean;
  loop: boolean;
  duration: number;
  useLoopCurve: boolean;
  loopDuration: number;
  useEndCurve: boolean;
  endDuration: number;
  // Unity Material.renderQueue when authored on the entity VFX asset/material.
  renderQueue?: number;
  // Null when the effect does not use the cutoff plane
  cutoff: EntityVfxCutoff | null;
  // Source fields this engine does not reproduce, by name (see the cook report)
  unsupported: string[];
}

export interface EntityVfxDissolveCurves {
  dissolve: VfxCurve;
  cutoff: VfxCurve;
}

// EntityVFXDissolveController: turns on the materials' dissolve keyword and drives the dissolve
// threshold and the cutoff plane. Exclusive with other keyword effects unless both allow it.
export interface EntityVfxDissolve extends EntityVfxBase {
  kind: 'dissolve';
  allowSimultaneous: boolean;
  stopShadowCasting?: boolean;
  uvSet: number;
  cutoffUseDissolve: number;
  // File under _vfx/textures/; null when the export left the texture reference unresolved
  dissolveTexture: string | null;
  dissolveTextureST: Vec4;
  edgeSharp: number;
  emissiveColor: Vec4;
  emissiveEdge: number;
  useLocalScreenUV: boolean;
  start: EntityVfxDissolveCurves;
  loopCurves: EntityVfxDissolveCurves;
  end: EntityVfxDissolveCurves;
}

// EntityVFXCurveData: a curve on a named material property of the effect's material
export type EntityVfxCustomCurve =
  | { property: string; kind: 'float'; curve: VfxCurve; range?: [number, number] }
  | { property: string; kind: 'vector'; curves: [VfxCurve, VfxCurve, VfxCurve, VfxCurve] }
  // The texture's scale (xy) and offset (zw), i.e. `<property>_ST`
  | { property: string; kind: 'textureST'; curves: [VfxCurve, VfxCurve, VfxCurve, VfxCurve] };

export interface EntityVfxAdditiveCurves {
  opacity: VfxCurve;
  dissolve: VfxCurve;
  custom: EntityVfxCustomCurve[];
}

// EntityVFXAdditiveMaterialController: draws `material` (from the effect's preset) over every
// selected renderer of the entity while it plays.
export interface EntityVfxAdditive extends EntityVfxBase {
  kind: 'additive';
  // `<name>.preset.json` beside this file, and the material in it
  preset: string;
  material: string;
  enableVertColorIfMeshHasVFXVertColor: boolean;
  // The preset's _DisableVertColor is 0: the overlay reads the mesh's vertex color, so the
  // effect turns off the particle instance color in its place
  vertColorFromPreset: boolean;
  useDissolveCurve: boolean;
  useScanCurve: boolean;
  useStartCurve: boolean;
  start: EntityVfxAdditiveCurves & { scan: VfxCurve; cutoff: VfxCurve };
  loopCurves: EntityVfxAdditiveCurves;
  end: EntityVfxAdditiveCurves;
}

// EntityVFXSetParamsController: writes its curves into the materials of the selected renderers
// (a float into every renderer of the helper, whatever the mask). The writes stay after the
// effect has stopped unless `restoreOnStop`: the effect writes into material instances that keep
// a value until it is written again.
export interface EntityVfxSetParams extends EntityVfxBase {
  kind: 'setParams';
  restoreOnStop: boolean;
  start: EntityVfxCustomCurve[];
  loopCurves: EntityVfxCustomCurve[];
  end: EntityVfxCustomCurve[];
}

// EntityVFXAfterImageController: leaves ghosts of the entity's renderers behind, each a copy
// of them frozen in the pose of its capture time, drawn in `material` and fading over
// `lifeTime`. Captures are taken while the effect is in Start: with timeMode 0 every
// `timeInterval` from its start up to `duration` (without end when it loops), with timeMode 1
// at each `timeBurst` time, its Start ending at the last one.
export interface EntityVfxAfterImage extends EntityVfxBase {
  kind: 'afterImage';
  timeMode: 0 | 1;
  timeInterval: number;
  timeBurst: number[];
  lifeTime: number;
  // `<name>.preset.json` beside this file, and the material in it
  preset: string;
  material: string;
  // Over a ghost's age / lifeTime
  opacity: VfxCurve;
  dissolve: VfxCurve;
  custom: EntityVfxCustomCurve[];
  // Optional depth-only pre-pass material and inverted-hull outline material from the preset.
  depthOnlyMaterial?: string;
  materialOutline?: string;
  opacityCurveOutline?: VfxCurve;
  customCurvesOutline?: EntityVfxCustomCurve[];
}

export type EntityVfx =
  | EntityVfxDissolve
  | EntityVfxAdditive
  | EntityVfxSetParams
  | EntityVfxAfterImage;

export interface EntityVfxFile {
  schemaVersion: 1;
  effect: EntityVfx;
}
