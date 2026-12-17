import { FrameData, InstanceBatch, ParticleBatch, RenderData } from '../../../frame/types';
import { vec3 } from 'gl-matrix';
import {
  particlePipelineKey,
  particlePipelineState,
  ParticlePipelineState,
} from '../../core/pipeline/particlePipeline';
import { materialFaceCulling } from '../../../material/types';
import { generateSemanticCacheKey, generateSemanticPipelineKey } from '../../core/pipeline/types';
import type {
  DrawWalk,
  MaterialDrawRoute,
  MaterialFamilies,
  MaterialFamily,
} from '../../core/materialFamily';
import { GeometryCacheItem } from '../../core/types';
import { sceneSettings } from '../sceneSettings';
import { boxInFrustum, frustumPlanes } from './frustum';

/**
 * One sortable draw in the frame's ordered draw lists.
 *
 * Built by `buildDrawLists` with only the fields ordering needs; the GPU resource references
 * are filled in later, during each pass's async prepare phase, so that encoding can stay
 * fully synchronous. Ordering contract: docs/renderer-frame-contract.md.
 */
export interface DrawItem {
  /** The renderable this draw comes from. One renderable can appear in several lists. */
  renderable: RenderData;
  /**
   * Sort key standing in for pipeline identity. For the opaque/transparent walks it is the
   * semantic cache key, so equal keys are one pipeline and sort adjacent. Draws routed to a
   * pass-private stage carry that stage's fixed tag instead (`STAGE_TAG`): the stage builds
   * and binds its own pipeline, so the value is only a label.
   */
  pipelineKey: string;
  /** View-space distance for back-to-front ordering; 0 for lists that do not sort by depth. */
  viewDepth: number;
  /** `_TransparentSortPriority`: higher renders later (on top), between rendererPriority and depth. */
  sortPriority?: number;
  /** Unity `Material.renderQueue` for transparent pass routing and primary sort order (0 when absent). */
  renderQueue?: number;
  /** Unity `Renderer.sortingLayerID` / layer rank (0 when absent). */
  sortingLayer?: number;
  /** Unity `Renderer.rendererPriority` (0 when absent). */
  rendererPriority?: number;
  /** False when color writes are disabled (depth-only draw, writeMask = 0). */
  colorWrite?: boolean;
  /**
   * Stencil reference the draw runs with (its material family's MaterialDrawRoute);
   * undefined leaves the pass's current reference in place.
   */
  stencilRef?: number;
  /** MaterialDrawRoute.opaqueRank: the opaque walk's order after renderOrder. */
  opaqueRank?: number;
  /** Resolved in the prepare phase — see the interface note. */
  pipeline?: GPURenderPipeline;
  /** Resolved in the prepare phase — see the interface note. */
  geometry?: GeometryCacheItem;
  /**
   * The bind group its material binds at group 2 in the stage drawing it, resolved in the
   * prepare phase like the pipeline: what a frame draws with is the frame's own, never a table
   * on the stage that another prepare refills.
   */
  bindGroup?: GPUBindGroup;
}

/** A draw's prepared group-2 bind group (DrawItem.bindGroup). */
export function drawBindGroup(item: DrawItem): GPUBindGroup {
  return preparedBindGroup(item.bindGroup, item.renderable);
}

/**
 * A bind group a pass's prepare resolved onto a frame's draw of `renderable`: a draw encoded
 * without it was not prepared for this frame, an error rather than a reason to keep whatever
 * group the pass last bound.
 */
export function preparedBindGroup(
  group: GPUBindGroup | undefined,
  renderable: RenderData,
): GPUBindGroup {
  if (!group) {
    throw new Error(`[draw] ${renderable.materialKey} has no bind group: not prepared`);
  }
  return group;
}

/**
 * One particle batch's instanced draw (FrameData.particles), sorted into either `opaque`
 * (when its material routes to the opaque walk) or a transparent list alongside blend meshes.
 * Its order keys mirror a mesh item's — `order` stands where a mesh's renderOrder does — so
 * the comparators read both kinds alike.
 */
export interface ParticleDrawItem {
  particle: ParticleBatch;
  pipelineState: ParticlePipelineState;
  /** particlePipelineKey: the particle stage's pipeline cache key. */
  pipelineKey: string;
  renderQueue?: number;
  sortingLayer?: number;
  /** The batch's sortingOrder. */
  order: number;
  rendererPriority?: number;
  sortPriority: number;
  /** View-space distance of the batch center plus its sortingFudge * worldUnitsPerMetre. */
  viewDepth: number;
  /** MaterialDrawRoute.opaqueRank when drawn in the opaque walk. */
  opaqueRank?: number;
  /** Whether the particle pipeline writes depth (true for opaque/dither-cutout particles). */
  depthWrite?: boolean;
  /** As a mesh item's (DrawItem.stencilRef). */
  stencilRef?: number;
  /** Resolved in the prepare phase (ParticleStage.prepare). */
  pipeline?: GPURenderPipeline;
  shape?: GeometryCacheItem;
  instanceBuffer?: GPUBuffer;
  transform?: GPUBindGroup;
}

/**
 * One instance batch's draw (FrameData.instances), encoded after the opaque walk by the
 * instance stage.
 */
export interface InstanceDrawItem {
  batch: InstanceBatch;
  /** The instance stage's pipeline cache key. */
  pipelineKey: string;
  /** Resolved in the prepare phase (InstanceStage.prepare). */
  pipeline?: GPURenderPipeline;
  geometry?: GeometryCacheItem;
  instanceBuffer?: GPUBuffer;
  /** Byte offset of the batch's records in `instanceBuffer` (a cull set's range). */
  instanceOffset?: number;
  /** A stream or cull set batch's indirect draw. */
  indirect?: { buffer: GPUBuffer; offset: number };
  transform?: GPUBindGroup;
}

export type TransparentDrawItem = DrawItem | ParticleDrawItem;
export type OpaqueDrawItem = DrawItem | ParticleDrawItem;

export function isParticleDraw(item: TransparentDrawItem): item is ParticleDrawItem {
  return 'particle' in item;
}

/**
 * The frame's draws, split by the order ForwardPass has to encode them in.
 *
 * A renderable's main draw lands in at most one of `opaque` / `transparent` / `distortion` /
 * `afterDistortion` / `late`, and it may additionally appear in its material family's stage lists,
 * which re-draw the same geometry with the stage's own pipelines.
 */
export interface DrawLists {
  /**
   * Main draws of every non-blend material (meshes and opaque/dither-cutout particle batches),
   * encoded first before `sceneDepthResolve`. Sorted by renderOrder, then by the family's opaque
   * rank (the HGRP stencil groups), then by state-change cost, since depth testing makes the
   * order otherwise free.
   */
  opaque: OpaqueDrawItem[];
  /**
   * The instance batches, encoded right after the opaque walk with which they share the depth
   * test. Sorted by pipeline, then material, then geometry.
   */
  instanced: InstanceDrawItem[];
  /**
   * Main draws of every blend material, encoded after the opaque walk and the stages that
   * depend on opaque depth. Sorted strictly back-to-front — blending correctness outranks
   * state dedup. Every particle batch draws here too, in the same order (Unity's transparent
   * queue: sorting order, then render-queue priority, then distance).
   */
  transparent: TransparentDrawItem[];
  /**
   * The distortion shaders' draws (MaterialDrawRoute.walk), encoded after everything
   * the transparent walk and its hulls drew, in a pass of their own over a copy of the scene
   * color they sample. Sorted like `transparent`.
   */
  distortion: TransparentDrawItem[];
  /**
   * Blend draws of the materials that set _RenderTransparentAfterDistortion, encoded after
   * `distortion`, over the distorted image. Sorted like `transparent`.
   */
  afterDistortion: TransparentDrawItem[];
  /**
   * Blend draws that come after every other transparent walk, as a queue of their own: no
   * sorting order or distance moves one of them under a draw of an earlier walk. Sorted like
   * `transparent`.
   */
  late: TransparentDrawItem[];
  /**
   * Each material family's stage lists (MaterialDrawRoute.stageLists), encoded by the family's
   * forward stage. Their draws rely on the depth test, not on order, so each list is in
   * state-cost order.
   */
  stages: Map<MaterialFamily, Map<string, DrawItem[]>>;
}

// Plain code-unit comparison: sort keys are opaque cache ids, locale rules must not apply.
function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Cheapest encode order for draws whose visual result does not depend on order: group the
 * draws that share a material, then those that share geometry, so the encode walk re-binds
 * as rarely as possible. Every list but `transparent` uses it.
 */
function byStateCost(a: DrawItem, b: DrawItem): number {
  return (
    compareKeys(a.renderable.materialKey, b.renderable.materialKey) ||
    compareKeys(a.renderable.geometryId, b.renderable.geometryId)
  );
}

const scratchBoundsCenter = vec3.create();

/**
 * View-space distance of the geometry bounds center, for transparent draw ordering
 */
function computeViewDepth(renderable: RenderData, viewMatrix: Float32Array): number {
  const { min, max } = renderable.geometryData.bounds;
  vec3.set(
    scratchBoundsCenter,
    (min[0] + max[0]) / 2,
    (min[1] + max[1]) / 2,
    (min[2] + max[2]) / 2,
  );
  vec3.transformMat4(scratchBoundsCenter, scratchBoundsCenter, renderable.worldMatrix);
  vec3.transformMat4(scratchBoundsCenter, scratchBoundsCenter, viewMatrix);
  // Camera looks down -Z in view space, so distance in front of the camera is -z
  return -scratchBoundsCenter[2];
}

function itemMaterialKey(item: OpaqueDrawItem): string {
  return isParticleDraw(item) ? item.particle.materialKey : item.renderable.materialKey;
}

function itemGeometryKey(item: OpaqueDrawItem): string {
  return isParticleDraw(item) ? (item.particle.meshGeometryId ?? '') : item.renderable.geometryId;
}

function materialRenderQueue(material: RenderData['material']): number | undefined {
  return (material as { renderQueue?: number }).renderQueue;
}

function materialColorWrite(material: RenderData['material']): boolean | undefined {
  return (material as { colorWrite?: boolean }).colorWrite;
}

function isAfterDistortionQueue(renderQueue: number | undefined): boolean {
  if (renderQueue === undefined) {
    return false;
  }
  return (
    (renderQueue >= 3460 && renderQueue <= 3640) ||
    (renderQueue >= 3660 && renderQueue <= 3740)
  );
}

// A mesh's renderOrder and a batch's sortingOrder are the same key: Unity's sortingOrder,
// which ranks ahead of rendererPriority and distance.
function transparentOrder(item: TransparentDrawItem): number {
  return isParticleDraw(item) ? item.order : item.renderable.renderOrder;
}

/**
 * A batch's draw item. Unity applies sortingFudge (authored in metres) as a bias on the camera
 * distance, not as a key of its own: a lower fudge reads as nearer, so the batch draws later,
 * over what it overlaps.
 */
function particleDraw(
  batch: ParticleBatch,
  route: MaterialDrawRoute,
  viewMatrix: Float32Array,
  idle: boolean,
  families: MaterialFamilies,
  worldUnitsPerMetre: number,
): ParticleDrawItem | null {
  if ((batch.count === 0 && !idle) || !route.walk) {
    return null;
  }
  vec3.set(scratchBoundsCenter, batch.center[0], batch.center[1], batch.center[2]);
  vec3.transformMat4(scratchBoundsCenter, scratchBoundsCenter, viewMatrix);
  const pipelineState = particlePipelineState(batch, families);
  const depthWrite = route.walk === 'opaque';
  const baseKey = particlePipelineKey(pipelineState);
  const renderQueue =
    batch.override?.renderQueue ?? batch.renderQueue ?? materialRenderQueue(batch.material) ?? 0;
  return {
    particle: batch,
    pipelineState,
    pipelineKey: depthWrite ? `${baseKey}|dw` : baseKey,
    renderQueue,
    sortingLayer: batch.sortingLayer ?? 0,
    order: batch.sortingOrder,
    rendererPriority: batch.rendererPriority ?? 0,
    sortPriority: route.sortPriority ?? 0,
    viewDepth: -scratchBoundsCenter[2] + batch.sortingFudge * worldUnitsPerMetre,
    opaqueRank: route.opaqueRank,
    depthWrite,
    stencilRef: route.stencilRef,
  };
}

function instanceDraw(batch: InstanceBatch): InstanceDrawItem {
  return { batch, pipelineKey: instancePipelineKey(batch) };
}

/**
 * What separates two instance pipelines: the material family (a procedural material's shape),
 * ghost or solid, and the face culling.
 */
export function instancePipelineKey(batch: InstanceBatch): string {
  const ghost = batch.ghost ? '|ghost' : '';
  const { material } = batch;
  const family =
    material.materialType === 'procedural' ? `procedural+${material.shape}` : material.materialType;
  return `instanced|${family}${ghost}|${materialFaceCulling(material)}`;
}

// The solid batches, then the blended ones over them: belts, the icons riding over them, then
// ghosts
const INSTANCE_LAYER = { gltf: 0, procedural: 0, flow: 1, icon: 2 } as const;
function instanceLayer(batch: InstanceBatch): number {
  return batch.ghost ? 3 : INSTANCE_LAYER[batch.material.materialType];
}

/** The route of a material: its family's, or the renderer's own (blend or not). */
function routeOf(material: RenderData['material'], families: MaterialFamilies): MaterialDrawRoute {
  return (
    families.of(material.materialType)?.route(material) ?? {
      walk: material.alphaMode === 'blend' ? 'transparent' : 'opaque',
    }
  );
}

export interface DrawListOptions {
  /**
   * Keep the particle and instance batches with nothing in them. They draw nothing this frame;
   * a preload wants them, since their pipelines are what the frame they first fill in needs.
   */
  idleBatches?: boolean;
  /**
   * Leave out the instance batches whose bounds lie outside the camera's view. The frame's
   * lists cull; a preload's do not, since what it builds is for whatever the camera turns to.
   */
  cull?: boolean;
  /** Scale from authored metres (sortingFudge) to engine world units. */
  worldUnitsPerMetre?: number;
}

/**
 * Build the frame's ordered draw lists. Routing (which lists a renderable joins) and ordering
 * (how each list is sorted) are kept apart on purpose: the first is material semantics, the
 * second is a property of the pass that encodes the list.
 */
export function buildDrawLists(
  frameData: FrameData,
  families: MaterialFamilies,
  options: DrawListOptions = {},
): DrawLists {
  const lists: DrawLists = {
    opaque: [],
    instanced: [],
    transparent: [],
    distortion: [],
    afterDistortion: [],
    late: [],
    stages: new Map(),
  };
  const viewMatrix = frameData.scene.camera.viewMatrix;
  const worldUnitsPerMetre = options.worldUnitsPerMetre ?? sceneSettings.worldUnitsPerMetre;

  for (const renderable of frameData.renderables) {
    if (!renderable.shadowOnly) route(renderable, lists, viewMatrix, families);
  }
  for (const batch of frameData.particles) {
    const batchRoute = routeOf(batch.material, families);
    const item = particleDraw(
      batch,
      batchRoute,
      viewMatrix,
      options.idleBatches ?? false,
      families,
      worldUnitsPerMetre,
    );
    if (!item) continue;
    if (batchRoute.walk === 'opaque') {
      lists.opaque.push(item);
      continue;
    }
    const walk =
      batchRoute.walk === 'transparent' && isAfterDistortionQueue(item.renderQueue)
        ? 'afterDistortion'
        : batchRoute.walk!;
    walkList(lists, walk).push(item);
  }

  const frustum = options.cull
    ? frustumPlanes(frameData.scene.camera.viewProjectionMatrix)
    : undefined;
  for (const batch of frameData.instances) {
    const { records, bounds } = batch;
    const empty = (records.kind === 'upload' || records.kind === 'static') && records.count === 0;
    if (empty && !options.idleBatches) continue;
    if (frustum && bounds && !boxInFrustum(frustum, bounds.min, bounds.max)) continue;
    lists.instanced.push(instanceDraw(batch));
  }

  lists.opaque.sort(
    (a, b) =>
      transparentOrder(a) - transparentOrder(b) ||
      (a.opaqueRank ?? 0) - (b.opaqueRank ?? 0) ||
      compareKeys(a.pipelineKey, b.pipelineKey) ||
      compareKeys(itemMaterialKey(a), itemMaterialKey(b)) ||
      compareKeys(itemGeometryKey(a), itemGeometryKey(b)),
  );
  lists.instanced.sort(
    (a, b) =>
      instanceLayer(a.batch) - instanceLayer(b.batch) ||
      compareKeys(a.pipelineKey, b.pipelineKey) ||
      compareKeys(a.batch.materialKey, b.batch.materialKey) ||
      compareKeys(a.batch.geometryId, b.batch.geometryId),
  );
  lists.transparent.sort(byTransparentOrder);
  lists.distortion.sort(byTransparentOrder);
  lists.afterDistortion.sort(byTransparentOrder);
  lists.late.sort(byTransparentOrder);
  // The stage draws write depth or test against it, so whatever order they are encoded in
  // resolves the same — state cost is the only thing left to optimize.
  for (const stageLists of lists.stages.values()) {
    for (const draws of stageLists.values()) draws.sort(byStateCost);
  }

  return lists;
}

// Unity URP transparent queue order: renderQueue, sortingLayer, sortingOrder, rendererPriority,
// material _TransparentSortPriority, then back to front.
function byTransparentOrder(a: TransparentDrawItem, b: TransparentDrawItem): number {
  return (
    (a.renderQueue ?? 0) - (b.renderQueue ?? 0) ||
    (a.sortingLayer ?? 0) - (b.sortingLayer ?? 0) ||
    transparentOrder(a) - transparentOrder(b) ||
    (a.rendererPriority ?? 0) - (b.rendererPriority ?? 0) ||
    (a.sortPriority ?? 0) - (b.sortPriority ?? 0) ||
    b.viewDepth - a.viewDepth
  );
}

/** The depth-sorted list of a transparent walk. */
function walkList(lists: DrawLists, walk: Exclude<DrawWalk, 'opaque'>): TransparentDrawItem[] {
  switch (walk) {
    case 'distortion':
      return lists.distortion;
    case 'afterDistortion':
      return lists.afterDistortion;
    case 'late':
      return lists.late;
    case 'transparent':
      return lists.transparent;
  }
}

/** Which lists one renderable joins. */
function route(
  renderable: RenderData,
  lists: DrawLists,
  viewMatrix: Float32Array,
  families: MaterialFamilies,
): void {
  const family = families.of(renderable.material.materialType);
  const route = routeOf(renderable.material, families);

  if (family && route.stageLists?.length) {
    let stageLists = lists.stages.get(family);
    if (!stageLists) {
      stageLists = new Map();
      lists.stages.set(family, stageLists);
    }
    for (const id of route.stageLists) {
      let draws = stageLists.get(id);
      if (!draws) {
        draws = [];
        stageLists.set(id, draws);
      }
      // The stage owns the pipeline: the key is only a label
      draws.push({ renderable, pipelineKey: id, viewDepth: 0 });
    }
  }

  if (!route.walk) {
    return;
  }

  const semanticKey = generateSemanticPipelineKey(
    renderable.material,
    renderable.geometryData,
    {},
    family,
  );
  const colorWrite = renderable.colorWrite ?? materialColorWrite(renderable.material);
  const baseKey = generateSemanticCacheKey(semanticKey);
  const renderQueue =
    renderable.vfx?.override?.renderQueue ??
    renderable.renderQueue ??
    materialRenderQueue(renderable.material) ??
    0;
  const item: DrawItem = {
    renderable,
    pipelineKey: colorWrite === false ? `${baseKey}|cw0` : baseKey,
    viewDepth: 0,
    renderQueue,
    sortingLayer: renderable.sortingLayer ?? 0,
    rendererPriority: renderable.rendererPriority ?? 0,
    ...(colorWrite === false ? { colorWrite: false } : {}),
    stencilRef: route.stencilRef,
  };

  if (route.walk === 'opaque') {
    item.opaqueRank = route.opaqueRank;
    lists.opaque.push(item);
    return;
  }
  item.viewDepth = computeViewDepth(renderable, viewMatrix);
  item.sortPriority = route.sortPriority ?? 0;
  const walk =
    route.walk === 'transparent' && isAfterDistortionQueue(renderQueue)
      ? 'afterDistortion'
      : route.walk;
  walkList(lists, walk).push(item);
}
