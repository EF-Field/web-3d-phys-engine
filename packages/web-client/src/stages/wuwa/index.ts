import { Mesh3DComponent } from '@ecs/components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { MeshRenderComponent } from '@ecs/components/rendering/render/MeshRenderComponent';
import { preloadEntities } from '@ecs/systems/rendering/preload';
import { ModelBoundsComponent } from '@ecs/components/rendering/ModelBoundsComponent';
import { SkeletonComponent } from '@ecs/components/rendering/SkeletonComponent';
import { ActiveCameraTag } from '@ecs/components/rendering/camera/ActiveCameraTag';
import type { Entity } from '@ecs/core/ecs/Entity';
import { World } from '@ecs/core/ecs/World';
import { enclosingSphere, entityWorldSphere, type WorldSphere } from '@ecs/utils/worldBounds';
import { type ByteSource, meterDownloads, readJson } from '@renderer/assets/download';
import type { AssetLoadProgress } from '@renderer/webGPU/core/AssetLoader';
import type { AnimatedModel } from '@animation/rig';
import { clipSourceOf } from '@animation/graph/clipSource';
import { AnimGraphComponent } from '@ecs/components/rendering/AnimGraphComponent';
import { playClip, playGraph } from '@ecs/entities/clipPlayback';
import type { RendererExtensions } from '@renderer/webGPU/core/materialFamily';
import { WUWA_HEAD_JOINT } from '@wuwa/render/material/descriptor';
import { createWuwaMaterialFamily } from '@wuwa/render/family';
import { wuwaRenderSettings } from './renderSettings';
import { loadWuwaModel } from '@wuwa/prefabs/model';
import { loadWuwaClip, wuwaClipGraph } from '@wuwa/prefabs/clips';
import { loadWuwaSwap, type WuwaSwapMaterials } from '@wuwa/prefabs/swap';
import { wuwaSwappedPreset } from '@wuwa/render/material/swap';
import type {
  WuwaAttachment,
  WuwaAttachmentKind,
  WuwaMaterialSwap,
  WuwaPreset,
  WuwaWardrobeIndex,
} from '@wuwa/formats/preset';
import { attachEyes } from '@ecs/entities/eyes';
import {
  attachWuwaModel,
  setWuwaAttachmentClips,
  setWuwaAttachmentVisible,
  setWuwaSheathed,
  setWuwaWeaponAttacks,
  wuwaReplacedSections,
} from '@wuwa/prefabs/attachments';
import {
  wuwaCarried,
  wuwaClipProps,
  type WuwaClipProps,
  wuwaShownAtRest,
} from '@wuwa/prefabs/fixedProps';
import {
  dressWuwaBody,
  loadWuwaWardrobeModel,
  releaseWuwaWardrobeModels,
  undressWuwaBody,
  wuwaDressedBody,
  type WuwaDressed,
  type WuwaWardrobeModel,
  wuwaWardrobeIndex,
} from '@wuwa/prefabs/dress';
import { drawWuwaParts, type WuwaModelParts, wuwaParts } from '@wuwa/prefabs/parts';
import { wuwaWardrobeCatalog } from '@wuwa/readers/wardrobe';
import { planOutfit, type Outfit, type WardrobeEntry } from '@ecs/wardrobe/outfit';
import { wearOutfit } from '@ecs/entities/wardrobeChange';
import { modelBounds, type ModelBounds } from '@renderer/assets/modelBounds';
import { AssetLoader } from '@renderer/webGPU/core/AssetLoader';
import { sceneSettings } from '@renderer/webGPU/renderer/sceneSettings';
import { createStore } from 'zustand/vanilla';

import type { CameraConfig, StageSetup } from '../../app/boot';
import { onSceneDoubleClick } from '../../ui/camera/pick';
import { cameraViews, setFocusProvider } from '../../ui/camera/views';
import { trackWardrobeLoad } from '../wardrobeLoad';
import { headSphere, rowSlots } from '../lineup';
import { applyFloorSettings, floorSettings } from '../backdrop';
import {
  enterPreviewEyes,
  followPreviewEyes,
  leavePreviewEyes,
  previewEyesActive,
  previewEyesTarget,
  type PreviewEyesSubject,
} from '../previewEyes';
import { retainCachedAssets } from '../../app/assetCache';
import { buildPackSource } from '../../app/buildPackSource';
import { publishedFetch } from '../../app/publishedFetch';
import type { PackSourcePool } from '../../app/buildPackServices';
import type { Portrait } from '../../ui/workbench/types';
import { openWuwaAssetSet, type WuwaAssetSet } from './assetSet';
import { installWuwaAutomation } from './automation';
import {
  wuwaCharacters,
  type WuwaAssetManifest,
  type WuwaCharacterEntry,
  type WuwaClipIndex,
  type WuwaClipRow,
} from './manifest';

// The Wuthering Waves character stage (`?stage=wuwa`, `&char=a,b` picks who is on stage first,
// the rest of the query as ../request.ts has it). The roster is whatever the cooked set under
// assets/wuwa holds, read from its manifest. Any number of characters stand on stage at once,
// side by side in a row that re-packs around whoever is on it; a character's model is fetched
// the first time it goes on.

// A character stands about 1.6 m tall on the floor: the orbit looks at its chest
export const WUWA_CAMERA: CameraConfig = {
  target: [0, -0.2, 0],
  distance: 9,
  elevationDegrees: 8,
  fov: 30,
};

// What the renderer is created with to draw the wuwa materials
export function wuwaRendererExtensions(): RendererExtensions {
  return { materialFamilies: [createWuwaMaterialFamily(wuwaRenderSettings)] };
}

export interface WuwaStageState {
  // The set's manifest
  manifest: WuwaAssetManifest;
  characters: readonly WuwaCharacterEntry[];
  // The characters on stage, in row order, and those whose model is being fetched
  onStage: readonly string[];
  loading: readonly string[];
  // How far each loading character's files have come
  progress: Readonly<Record<string, AssetLoadProgress>>;
  // The character the camera keys act on; none frames the whole row
  focused: string;
  // What each character on stage plays: its clips once their index is read, the one picked
  clips: Readonly<Record<string, readonly WuwaClipRow[]>>;
  playback: Readonly<Record<string, WuwaPlayback>>;
  // The material swaps of each character on stage, and which holds
  swaps: Readonly<Record<string, WuwaSwaps>>;
  // What of each character on stage can be shown and hidden: its parts and what it carries
  parts: Readonly<Record<string, readonly WuwaPartRow[]>>;
  attachments: Readonly<Record<string, readonly WuwaAttachmentRow[]>>;
  // What each complete body on stage wears, and the wardrobe it wears from
  wardrobes: Readonly<Record<string, WuwaWardrobeState>>;
  // The camera sees from the focused character's eyes
  firstPerson: boolean;
}

/** A body's wardrobe: its body type's catalog, the models its items come from, and what is worn. */
export interface WuwaWardrobeState {
  sources: WuwaWardrobeIndex['sources'];
  catalog: readonly WardrobeEntry[];
  outfit: Outfit;
  // Models of the outfit are still loading
  pending: boolean;
}

/**
 * A part of a character's model (preset.json `parts`): mesh nodes with all their passes, a
 * semantic part (hair, shoes, skirt) in a model cut into parts.
 */
export interface WuwaPartRow {
  id: string;
  hideable: boolean;
  visible: boolean;
}

/**
 * A model a character carries (preset.json `attachments` and `fixedProps`). One the game does not draw outside a
 * skill starts hidden and is fetched the first time it is shown, by hand or by a clip that brings it
 * out; a weapon starts put away.
 */
export interface WuwaAttachmentRow {
  id: string;
  kind: WuwaAttachmentKind;
  // The UE mesh asset
  mesh: string;
  status: 'idle' | 'loading' | 'ready' | 'failed';
  // The viewer's choice, which a clip that shows or hides the model overrides while it plays
  visible: boolean;
  // A weapon's: on its sheathed place rather than in hand
  sheathed?: boolean;
}

export interface WuwaSwaps {
  rows: readonly WuwaSwapRow[];
  // The controller whose materials are drawn; empty: the character's own
  active: string;
  // The controller whose textures are loading
  pending: string;
}

/** A material swap as the workbench lists it. */
export interface WuwaSwapRow {
  controller: string;
  apply: WuwaMaterialSwap['apply'];
  dataType: WuwaMaterialSwap['dataType'];
  time: WuwaMaterialSwap['time'];
  keep: boolean;
  // Slots the swap names, and of those the ones left as they are (wuwaSwappedPreset): a shared
  // effect material the cook does not carry, or a base material the family does not draw
  slots: number;
  skipped: number;
}

export interface WuwaPlayback {
  // Empty: the bind pose
  clip: string;
  loop: boolean;
  playing: boolean;
  speed: number;
}

/** The stage's state, which the workbench reads; only the stage writes it. */
export const wuwaStage = createStore<WuwaStageState>()(() => ({
  manifest: { files: {} },
  characters: [],
  onStage: [],
  loading: [],
  progress: {},
  focused: '',
  clips: {},
  playback: {},
  swaps: {},
  parts: {},
  attachments: {},
  wardrobes: {},
  firstPerson: false,
}));

export interface WuwaControls {
  world: World;
  // Puts the character on stage when it is not, and focuses it
  showCharacter(id: string): Promise<void>;
  setOnStage(id: string, onStage: boolean): Promise<void>;
  focus(id: string): void;
  // Plays one of the character's clips by hand (empty: the bind pose), loading it first
  playClip(id: string, clip: string): Promise<void>;
  setPlayback(
    id: string,
    playback: Partial<Pick<WuwaPlayback, 'loop' | 'playing' | 'speed'>>,
  ): void;
  seek(id: string, time: number): void;
  // Where the character's clip is, in seconds
  playhead(id: string): number;
  // Draws the character under one of its material swaps (empty: its own materials)
  applySwap(id: string, controller: string): Promise<void>;
  // Shows or hides a part of the character's model (a part that is not hideable refuses), or a
  // model it carries; the lists are the stage state's `parts` / `attachments`
  setPartVisible(id: string, part: string, visible: boolean): void;
  setAttachmentVisible(id: string, attachment: string, visible: boolean): void;
  // Puts a weapon away or in hand
  setAttachmentSheathed(id: string, attachment: string, sheathed: boolean): void;
  // Changes what a complete body wears: in each slot named, the item given (empty: nothing)
  wear(id: string, slots: Readonly<Record<string, string>>): Promise<void>;
}

interface StagedCharacter {
  entity: Entity;
  // Bind-pose bounds in model space; the row spaces characters by their width
  bounds: ModelBounds;
  // The head joint's node, which the face close-up frames; -1 when the rig has none
  head: number;
  preset: WuwaPreset;
  // The swap drawn, once its materials are in place
  swap?: WuwaSwapMaterials;
  parts: WuwaModelParts;
  // The world it stands in and the model it was loaded from, which its attachments ride on
  world: World;
  model: AnimatedModel;
  // What it carries, and which of its clips show or hide that, known once its clips are
  carried: readonly WuwaAttachment[];
  clipProps?: WuwaClipProps;
  // Its attachments by id, once loaded, and the sections of its own an outfit mesh draws in its place
  attachments: Map<string, { entity: Entity; replaces: readonly string[] }>;
  // A complete body's wardrobe models on stage
  dressed?: WuwaDressed;
  // Who plays its clips when it is not itself: a dressed body's are those of the model its face
  // is of
  animated?: Animated & { source: string };
}

// The entity a character's clips play on, the asset they are attached to and their index
interface Animated {
  entity: Entity;
  assetId: string;
  clips?: string;
}

function animatedOf(id: string): Animated | undefined {
  const character = staged.get(id);
  if (!character) return undefined;
  if (character.dressed) return character.animated;
  const entry = wuwaStage.getState().characters.find((candidate) => candidate.id === id);
  return { entity: character.entity, assetId: `wuwa_${id}`, clips: entry?.clips };
}

// Clear space between two characters' bind-pose boxes, in metres
const CHARACTER_GAP = 0.5;
// World units per metre, as the HGRP stage lays its characters out: the floor's cells and the
// orbit's range are sized for it, and the effect shaders measure metres through it
const STAGE_SCALE = 4;

const staged = new Map<string, StagedCharacter>();
// The eyes of a wuwa model are its one eye mesh (`<n>_MI_Eye`, both eyes in it)
const EYE_MESH = /_MI_Eye$/;
let stageWorld: World | undefined;

function syncFirstPerson(): void {
  wuwaStage.setState({ firstPerson: previewEyesActive() });
}

// Who the first person sees as: the focused character, or the only one on stage
function eyesSubject(): PreviewEyesSubject | undefined {
  const { focused, onStage } = wuwaStage.getState();
  const id = staged.has(focused) ? focused : onStage.length === 1 ? onStage[0] : undefined;
  const character = id === undefined ? undefined : staged.get(id);
  const model = id === undefined ? undefined : AssetLoader.getAssetData<'gltf'>(`wuwa_${id}`);
  if (!character || !model || !stageWorld) return undefined;
  attachEyes(
    stageWorld,
    character.entity,
    model,
    character.preset.headJoint ?? WUWA_HEAD_JOINT,
    EYE_MESH,
  );
  return { entity: character.entity, anchor: [0, 0, 0] };
}

/** Whether the camera can go to a character's eyes: one is focused, or alone on stage. */
export function canToggleWuwaFirstPerson(): boolean {
  const { focused, onStage } = wuwaStage.getState();
  return previewEyesActive() || staged.has(focused) || onStage.length === 1;
}

/** Moves the camera to the focused character's eyes, or back to the orbit view it left. */
export function toggleWuwaFirstPerson(): void {
  if (!stageWorld) return;
  if (!leavePreviewEyes(stageWorld)) {
    const subject = eyesSubject();
    if (subject) enterPreviewEyes(stageWorld, subject);
  }
  syncFirstPerson();
}

/** The camera's views, which take it back from a character's eyes first. */
export function wuwaOrbitViews() {
  if (stageWorld && leavePreviewEyes(stageWorld)) syncFirstPerson();
  return cameraViews();
}

export async function createWuwaStage(
  world: World,
  mountUI: (controls: WuwaControls) => unknown,
  workers: PackSourcePool,
): Promise<StageSetup> {
  sceneSettings.clearColor = [0.06, 0.06, 0.065];
  sceneSettings.worldUnitsPerMetre = STAGE_SCALE;
  // The character screen's key light (UI_SKY2, kb wuwa render-pipeline/lighting.md §3.1, §6):
  // GlobalCharacterDebugLightDirection (MPC c42), yaw 215°, elevation 45°, turned from the
  // screen's character facing UE −X to ours, +Z (a +90° turn about Y); the rim has its own
  // direction (calibration rim_direction). Its exposure is 1, through Kuro's own tone curve
  sceneSettings.lightDirection = [-0.4056, 0.7071, 0.5792];
  sceneSettings.exposure = 1;
  sceneSettings.tonemap = 'kuro';
  applyFloorSettings();
  stageWorld = world;
  installFocus(world);

  const controls: WuwaControls = {
    world,
    showCharacter: async (id) => {
      if (!wuwaStage.getState().onStage.includes(id)) await setOnStage(world, id, true);
      focus(id);
    },
    // A character switched on takes the frame from the home angles, so it is never added off
    // screen or seen from behind
    setOnStage: async (id, onStage) => {
      await setOnStage(world, id, onStage);
      if (onStage) cameraViews().focus({ resetAngles: true });
    },
    focus,
    playClip: (id, clip) => playCharacterClip(id, clip),
    setPlayback,
    seek: (id, time) => graphOf(id)?.posing?.seek(time),
    playhead,
    applySwap,
    setPartVisible,
    setAttachmentVisible,
    setAttachmentSheathed,
    wear,
  };
  // The set opens while the workbench mounts and the renderer starts
  const opened = openStage(workers);
  // Reported by bootApp, which may come to await it only after it failed
  opened.catch(() => undefined);
  await mountUI(controls);
  // The stage opens empty unless the query names who to show. The textures are decoded for the
  // device's block formats, known once the renderer runs, which is when the query is applied
  installWuwaAutomation(controls, {
    opened,
    state: () => wuwaStage.getState(),
    character: (id) => staged.get(id),
  });
  return { ownsUI: true, opened };
}

// The asset set and the roster it holds
async function openStage(workers: PackSourcePool): Promise<void> {
  // Loose files in dev; a deployment's sealed packs, with the reader it was built with
  assets = await openWuwaAssetSet(
    new URL(import.meta.env.VITE_WUWA_MANIFEST, window.location.href).href,
    {
      fetchFn: publishedFetch,
      readerLoader: buildPackSource(import.meta.env.VITE_WUWA_KEY, workers),
    },
  );
  // The published page's asset cache drops what this manifest no longer lists
  if (import.meta.env.PROD) void retainCachedAssets(assets.urls());
  const { manifest } = assets;
  const characters = wuwaCharacters(manifest);
  wuwaStage.setState({ manifest, characters });
  if (characters.length === 0) {
    console.warn('[wuwa] the asset set holds no character: cook one as assets/wuwa/<id>/<id>.glb');
  }
}

async function setOnStage(world: World, id: string, onStage: boolean): Promise<void> {
  const state = wuwaStage.getState();
  if (!onStage) {
    const character = staged.get(id);
    if (character && character.entity.id === previewEyesTarget()) {
      leavePreviewEyes(world);
      syncFirstPerson();
    }
    if (character?.dressed) undressWuwaBody(character.dressed);
    if (character) world.removeEntity(character.entity);
    character?.swap?.release();
    staged.delete(id);
    const { [id]: _clips, ...clips } = state.clips;
    const { [id]: _playback, ...playback } = state.playback;
    const { [id]: _swaps, ...swaps } = state.swaps;
    const { [id]: _parts, ...parts } = state.parts;
    const { [id]: _attachments, ...attachments } = state.attachments;
    const { [id]: _wardrobe, ...wardrobes } = state.wardrobes;
    wuwaStage.setState({
      wardrobes,
      onStage: state.onStage.filter((entry) => entry !== id),
      focused: state.focused === id ? '' : state.focused,
      clips,
      playback,
      swaps,
      parts,
      attachments,
    });
    relayout();
    return;
  }
  if (state.onStage.includes(id) || state.loading.includes(id)) return;
  const character = state.characters.find((entry) => entry.id === id);
  if (!character) throw new Error(`[wuwa] no character "${id}" in the asset set`);
  const assetId = `wuwa_${character.id}`;
  wuwaStage.setState({ loading: [...state.loading, id] });
  // Its attachments and the clip it stands in download after the model, so the figure is the
  // network's over the whole load
  const report = () => {
    const downloads = meter.progress();
    const waiting = meter.active > 0 || downloads.files === 0;
    reportProgress(id, { ...downloads, phase: waiting ? 'download' : 'processing' });
  };
  const meter = meterDownloads(report);
  try {
    await stageCharacter(world, character, assetId);
  } finally {
    meter.close();
    receivedProgress.delete(id);
    const { loading, progress } = wuwaStage.getState();
    const { [id]: _done, ...rest } = progress;
    wuwaStage.setState({ loading: loading.filter((entry) => entry !== id), progress: rest });
  }
}

async function stageCharacter(
  world: World,
  character: WuwaCharacterEntry,
  assetId: string,
): Promise<void> {
  const { id } = character;
  const preset = await loadCharacterModel(character, assetId);
  const model = AssetLoader.getAssetData<'gltf'>(assetId);
  if (!model) throw new Error(`[wuwa] ${id}: the model did not load`);
  const bounds = modelBounds(model);

  const entity = world.createEntity('object');
  entity.setLabel(assetId);
  entity.addComponent(
    world.createComponent(Mesh3DComponent, {
      descriptor: { type: 'gltf', primitiveType: 'triangle-list', assetId },
    }),
  );
  entity.addComponent(
    world.createComponent(Transform3DComponent, {
      position: [0, floorSettings.height, 0],
      rotation: [0, 0, 0],
      scale: [STAGE_SCALE, STAGE_SCALE, STAGE_SCALE],
    }),
  );
  // Hidden until everything it draws with is ready: shown now, it would stand in its bind pose
  // while its clip loads and stall the frames that build its pipelines and upload its textures
  entity.addComponent(world.createComponent(MeshRenderComponent, { visible: false }));
  // Every section is skinned: without a skeleton its draws have no joint palette. It holds the
  // bind pose until something plays on it
  entity.addComponent(world.createComponent(SkeletonComponent, {}));
  entity.addComponent(world.createComponent(AnimGraphComponent, {}));
  entity.addComponent(world.createComponent(ModelBoundsComponent, { bounds }));
  world.addEntity(entity);
  const head = model.nodes?.findIndex((node) => node.name === WUWA_HEAD_JOINT) ?? -1;
  const parts = wuwaParts(preset, model);
  const staging: StagedCharacter = {
    entity,
    bounds,
    head,
    preset,
    parts,
    world,
    model,
    carried: wuwaCarried(preset),
    attachments: new Map(),
  };
  staged.set(id, staging);
  // Row order is roster order, whatever order the loads finish in
  const order = wuwaStage.getState().characters.map((entry) => entry.id);
  const next = [...wuwaStage.getState().onStage, id].sort(
    (a, b) => order.indexOf(a) - order.indexOf(b),
  );
  wuwaStage.setState({
    onStage: next,
    playback: {
      ...wuwaStage.getState().playback,
      [id]: { clip: '', loop: true, playing: true, speed: 1 },
    },
    swaps: {
      ...wuwaStage.getState().swaps,
      [id]: {
        rows: (preset.materialSwaps ?? []).map((swap) => swapRow(preset, swap)),
        active: '',
        pending: '',
      },
    },
    parts: {
      ...wuwaStage.getState().parts,
      [id]: parts.parts.map(({ id: part, hideable }) => ({ id: part, hideable, visible: true })),
    },
    attachments: {
      ...wuwaStage.getState().attachments,
      [id]: staging.carried.map(attachmentRow),
    },
  });
  relayout();
  // A model cut into parts carries fills for openings none of its parts leaves while all are on
  drawParts(id);
  const attachments = (wuwaStage.getState().attachments[id] ?? []).flatMap((row) =>
    row.visible ? [loadAttachment(id, staging, row.id)] : [],
  );
  try {
    if (preset.body) await openWardrobe(id, staging);
    if (character.clips) await standInIdle(id, staging, character.clips);
    await Promise.all(attachments);
    await preloadEntities([
      entity,
      ...[...staging.attachments.values()].map((attachment) => attachment.entity),
    ]);
  } finally {
    // Shown whatever failed on the way: without its clip it stands in the bind pose
    if (staged.get(id) === staging) {
      entity.getComponent<MeshRenderComponent>(MeshRenderComponent.componentName).visible = true;
    }
  }
}

// A character stands in its idle, looping, once loaded, not in the bind pose
async function standInIdle(id: string, staging: StagedCharacter, clips: string): Promise<void> {
  const index = await readJson<WuwaClipIndex>(requireFile(clips));
  if (staged.get(id) !== staging) return;
  staging.clipProps = wuwaClipProps(staging.preset, index.clips);
  wuwaStage.setState({ clips: { ...wuwaStage.getState().clips, [id]: index.clips } });
  for (const attachment of staging.attachments.keys()) bindClips(id, staging, attachment);
  const idle = index.defaultClip;
  const playback = wuwaStage.getState().playback[id];
  if (idle && playback && index.clips.some((row) => row.name === idle)) {
    wuwaStage.setState({
      playback: { ...wuwaStage.getState().playback, [id]: { ...playback, loop: true } },
    });
    await playCharacterClip(id, idle);
  }
}

// The row re-packs around whoever is on stage, so taking a character off closes its gap. Each
// stands with its bounds' centre in x/z on its slot and its model origin on the floor. The row is
// laid out in metres and scaled into the world with the characters.
function relayout(): void {
  const row = wuwaStage.getState().onStage.flatMap((id) => staged.get(id) ?? []);
  const slots = rowSlots(
    row.map(({ bounds }) => bounds.max[0] - bounds.min[0]),
    CHARACTER_GAP,
  );
  row.forEach((character, i) => {
    const { min, max } = character.bounds;
    const slot = slots[i];
    character.entity
      .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
      .setPosition([
        STAGE_SCALE * (slot - (min[0] + max[0]) / 2),
        floorSettings.height,
        -STAGE_SCALE * ((min[2] + max[2]) / 2),
      ]);
  });
}

function focus(id: string): void {
  if (!staged.has(id)) return;
  wuwaStage.setState({ focused: id });
  if (stageWorld && previewEyesActive()) {
    followPreviewEyes(stageWorld, eyesSubject());
    syncFirstPerson();
    return;
  }
  cameraViews().focus();
}

function sphereOf(id: string): WorldSphere | undefined {
  const character = staged.get(id);
  return character && entityWorldSphere(character.entity);
}

function headSphereOf(id: string): WorldSphere | undefined {
  const character = staged.get(id);
  return character && headSphere(character.entity, character.head, character.bounds);
}

// The set the stage reads, once its manifest is open
let assets: WuwaAssetSet | undefined;

/**
 * A file of the set by its path below the set's root (`roster.json`, a portrait's `file`): its
 * bytes, wherever the set serves it (a loose URL in dev, a pack member deployed). Undefined until
 * the stage has opened the manifest, or for a path the set does not publish.
 */
export function wuwaSetFile(path: string): ByteSource | undefined {
  return setFile(path);
}

// A file of the set by its path below the set's root
function setFile(path: string): ByteSource | undefined {
  return assets?.file(path);
}

/**
 * A character's head portrait for the roster, read through the same asset set as its model (loose
 * in dev, from the packs in a deployment); undefined where none was exported.
 */
export function wuwaPortrait(entry: WuwaCharacterEntry): Portrait | undefined {
  // Cards sit in packs of their own, which the list must not pull
  const { head, headCircle } = entry.label.portraits ?? {};
  const file = head ?? headCircle;
  const image = file && wuwaSetFile(file.file);
  if (!file || !image) return undefined;
  return {
    image,
    texture: { width: file.width, height: file.height },
    crop: { x: 0, y: 0, width: file.width, height: file.height },
  };
}

function requireFile(path: string): ByteSource {
  const source = setFile(path);
  if (!source) throw new Error(`[wuwa] ${path} is not in the asset manifest`);
  return source;
}

function loadCharacterModel(character: WuwaCharacterEntry, assetId: string): Promise<WuwaPreset> {
  return loadWuwaModel({
    assetId,
    model: requireFile(character.model),
    preset: requireFile(character.preset),
    file: setFile,
    priority: 'high',
  });
}

/** What F, the presets and the face close-up frame, and the double-click that focuses. */
function installFocus(world: World): void {
  const focusedOrFirst = () => {
    const { focused, onStage } = wuwaStage.getState();
    return focused || onStage[0];
  };
  setFocusProvider({
    body: () => {
      const { focused, onStage } = wuwaStage.getState();
      if (focused) return sphereOf(focused);
      return enclosingSphere(onStage.flatMap((id) => sphereOf(id) ?? []));
    },
    head: () => {
      const id = focusedOrFirst();
      return id ? headSphereOf(id) : undefined;
    },
  });
  const camera = world.getEntitiesWithComponents([ActiveCameraTag])[0] as Entity | undefined;
  if (!camera) return;
  onSceneDoubleClick(
    camera,
    () =>
      wuwaStage.getState().onStage.flatMap((id) => {
        const sphere = sphereOf(id);
        return sphere ? [{ item: id, sphere }] : [];
      }),
    focus,
  );
}

function graphOf(id: string): AnimGraphComponent | undefined {
  return animatedOf(id)?.entity.tryGetComponent(AnimGraphComponent);
}

async function playCharacterClip(id: string, clip: string): Promise<void> {
  const character = staged.get(id);
  const animated = animatedOf(id);
  const playback = wuwaStage.getState().playback[id];
  if (!character || !animated || !playback) return;
  if (clip === '') {
    playGraph(animated.entity, undefined);
  } else {
    const rows = wuwaStage.getState().clips[id] ?? [];
    if (!animated.clips) throw new Error(`[wuwa] ${id} has no clips`);
    const current = () =>
      staged.get(id) === character && animatedOf(id)?.entity === animated.entity;
    try {
      await Promise.all([
        loadWuwaClip({
          assetId: animated.assetId,
          rows,
          clip,
          index: animated.clips,
          file: setFile,
        }),
        loadClipProps(id, character, clip),
      ]);
    } catch (error) {
      // The model it loads onto was taken off meanwhile (releaseUnworn)
      if (!current()) return;
      throw error;
    }
    if (!current()) return;
    playClip(animated.entity, clipGraph(id, clip, playback.loop), {
      clip,
      state: undefined,
      loop: playback.loop,
    });
  }
  setPlayback(id, {});
  wuwaStage.setState({
    playback: { ...wuwaStage.getState().playback, [id]: { ...playback, clip } },
  });
}

function clipGraph(id: string, clip: string, loop: boolean) {
  const assetId = animatedOf(id)?.assetId;
  const model = assetId === undefined ? undefined : AssetLoader.getAssetData<'gltf'>(assetId);
  const clips = model ? clipSourceOf(model) : () => undefined;
  return wuwaClipGraph(wuwaStage.getState().clips[id] ?? [], clip, loop, clips);
}

function setPlayback(
  id: string,
  change: Partial<Pick<WuwaPlayback, 'loop' | 'playing' | 'speed'>>,
): void {
  const playback = wuwaStage.getState().playback[id];
  const graph = graphOf(id);
  if (!playback || !graph) return;
  const next = { ...playback, ...change };
  graph.playing = next.playing;
  graph.speed = next.speed;
  wuwaStage.setState({ playback: { ...wuwaStage.getState().playback, [id]: next } });
  // A change of looping replays the clip from where it is
  if (change.loop !== undefined && change.loop !== playback.loop && next.clip !== '') {
    const entity = animatedOf(id)!.entity;
    const time = playhead(id);
    playClip(
      entity,
      clipGraph(id, next.clip, next.loop),
      {
        clip: next.clip,
        state: undefined,
        loop: next.loop,
      },
      time,
    );
  }
}

function playhead(id: string): number {
  const graph = graphOf(id)?.posing;
  const assetId = animatedOf(id)?.assetId;
  const model = assetId === undefined ? undefined : AssetLoader.getAssetData<'gltf'>(assetId);
  return (graph && model && graph.current(clipSourceOf(model))?.time) ?? 0;
}

// The loader reports every received chunk; the workbench needs at most one update per frame
const receivedProgress = new Map<string, AssetLoadProgress>();
let progressFrame = 0;

function reportProgress(id: string, progress: AssetLoadProgress): void {
  receivedProgress.set(id, progress);
  if (progressFrame) return;
  progressFrame = requestAnimationFrame(() => {
    progressFrame = 0;
    wuwaStage.setState({ progress: Object.fromEntries(receivedProgress) });
  });
}

function swapRow(preset: WuwaPreset, swap: WuwaMaterialSwap): WuwaSwapRow {
  const targets = Object.values(swap.slots);
  return {
    controller: swap.controller,
    apply: swap.apply,
    dataType: swap.dataType,
    time: swap.time,
    keep: swap.keep,
    slots: targets.length,
    skipped: wuwaSwappedPreset(preset, swap).skipped.length,
  };
}

function setSwaps(id: string, change: Partial<Pick<WuwaSwaps, 'active' | 'pending'>>): void {
  const swaps = wuwaStage.getState().swaps[id];
  if (!swaps) return;
  wuwaStage.setState({ swaps: { ...wuwaStage.getState().swaps, [id]: { ...swaps, ...change } } });
}

// The swap is the entity's: the model asset keeps its own materials, and the entity's render
// component draws the swap's in their place. The textures load before anything is replaced, so
// the character never draws half swapped; a later request wins over one still loading.
async function applySwap(id: string, controller: string): Promise<void> {
  const character = staged.get(id);
  if (!character) return;
  let next: WuwaSwapMaterials | undefined;
  if (controller !== '') {
    const swap = character.preset.materialSwaps?.find((entry) => entry.controller === controller);
    if (!swap) throw new Error(`[wuwa] ${id} has no material swap "${controller}"`);
    setSwaps(id, { pending: controller });
    try {
      next = await loadWuwaSwap({
        assetId: `wuwa_${id}`,
        preset: character.preset,
        swap,
        file: setFile,
        priority: 'high',
      });
    } catch (error) {
      if (wuwaStage.getState().swaps[id]?.pending === controller) setSwaps(id, { pending: '' });
      throw error;
    }
    if (staged.get(id) !== character || wuwaStage.getState().swaps[id]?.pending !== controller) {
      next.release();
      return;
    }
    for (const { slot, reason } of next.skipped) {
      console.warn(`[wuwa] ${id} ${controller}: ${slot} keeps its material (${reason})`);
    }
  }
  const render = character.entity.getComponent<MeshRenderComponent>(
    MeshRenderComponent.componentName,
  );
  for (const key of character.swap?.materials.keys() ?? []) render.replaceMaterial(key, undefined);
  character.swap?.release();
  character.swap = next;
  for (const [key, material] of next?.materials ?? []) render.replaceMaterial(key, material);
  setSwaps(id, { active: controller, pending: '' });
}

// A part the viewer hides is checked against its being hideable; a section an outfit mesh
// replaces is off whatever the viewer chose
function setPartVisible(id: string, part: string, visible: boolean): void {
  const character = staged.get(id);
  const found = character?.parts.parts.find((entry) => entry.id === part);
  if (!character || !found) throw new Error(`[wuwa] ${id} has no part "${part}"`);
  if (!visible && !found.hideable) throw new Error(`[wuwa] ${id}: part ${part} cannot be hidden`);
  updatePartRow(id, part, { visible });
  drawParts(id);
}

function drawParts(id: string): void {
  const character = staged.get(id);
  if (!character) return;
  if (character.dressed) {
    dress(id, character);
    return;
  }
  const rows = wuwaStage.getState().attachments[id] ?? [];
  const replaced = new Set(
    [...character.attachments].flatMap(([attachment, { replaces }]) =>
      rows.find((row) => row.id === attachment)?.visible ? replaces : [],
    ),
  );
  const render = character.entity.getComponent<MeshRenderComponent>(
    MeshRenderComponent.componentName,
  );
  const hidden = new Set(
    (wuwaStage.getState().parts[id] ?? []).filter((row) => !row.visible).map((row) => row.id),
  );
  drawWuwaParts(render, character.parts, hidden, replaced);
}

// A complete body comes on stage bare, with its body type's wardrobe to wear from
async function openWardrobe(id: string, character: StagedCharacter): Promise<void> {
  const { preset, world, entity } = character;
  const file = setFile(wuwaWardrobeIndex(preset.bodyType!));
  const index = file ? await readJson<WuwaWardrobeIndex>(file) : undefined;
  if (staged.get(id) !== character) return;
  character.dressed = wuwaDressedBody(world, entity, `wuwa_${id}`, preset, setFile);
  setWardrobe(id, {
    sources: index?.sources ?? [],
    catalog: index ? wuwaWardrobeCatalog(index) : [],
    outfit: {},
    pending: false,
  });
}

function setWardrobe(id: string, wardrobe: WuwaWardrobeState): void {
  wuwaStage.setState({ wardrobes: { ...wuwaStage.getState().wardrobes, [id]: wardrobe } });
}

// The nodes of a body the viewer switched off by its parts
function hiddenBodyNodes(id: string, character: StagedCharacter): Set<string> {
  const off = new Set(
    (wuwaStage.getState().parts[id] ?? []).filter((row) => !row.visible).map((row) => row.id),
  );
  return new Set(
    (character.preset.parts ?? [])
      .filter((part) => off.has(part.id))
      .flatMap((part) => part.nodes.map(({ node }) => node)),
  );
}

// Draws the body in what the stage says it wears; returns who plays its clips
function dress(id: string, character: StagedCharacter) {
  const outfit = wuwaStage.getState().wardrobes[id]?.outfit ?? {};
  return dressWuwaBody(character.dressed!, outfit, hiddenBodyNodes(id, character));
}

async function wear(id: string, slots: Readonly<Record<string, string>>): Promise<void> {
  const character = staged.get(id);
  const wardrobe = wuwaStage.getState().wardrobes[id];
  const dressed = character?.dressed;
  if (!character || !dressed || !wardrobe) throw new Error(`[wuwa] ${id} wears no wardrobe`);
  const { outfit, sources } = planOutfit(wardrobe.outfit, wardrobe.catalog, slots);
  setWardrobe(id, { ...wardrobe, outfit, pending: true });
  // The last change asked for is the one drawn: an earlier one still loading gives way
  const current = () =>
    staged.get(id) === character && wuwaStage.getState().wardrobes[id]?.outfit === outfit;
  const change = async () => {
    let leader: WuwaWardrobeModel | undefined;
    const drawn = await wearOutfit({
      load: () =>
        Promise.all(
          [...sources]
            .filter((source) => !dressed.models.has(source))
            .map((model) => loadWuwaWardrobeModel(dressed, model, 'high')),
        ),
      entities: () => [...dressed.models.values()].map((model) => model.source.entity),
      current,
      dress: () => {
        leader = dress(id, character);
      },
    });
    if (!drawn) return;
    // The body is drawn with the triangles the outfit leaves of it
    await preloadEntities([character.entity]);
    if (!current()) return;
    if (character.animated?.entity !== leader?.source.entity) {
      await followLeader(id, character, leader);
    }
  };
  try {
    await trackWardrobeLoad(id, change);
  } finally {
    releaseUnworn(id, character);
    if (current()) setWardrobe(id, { ...wuwaStage.getState().wardrobes[id], pending: false });
  }
}

// Also after a change another overtook or that failed: what it loaded may be worn by neither
function releaseUnworn(id: string, character: StagedCharacter): void {
  const dressed = character.dressed;
  if (!dressed) return;
  const inUse = new Set<string>();
  // Off stage it wears nothing, whatever finished loading since
  if (staged.get(id) === character) {
    const { outfit, catalog } = wuwaStage.getState().wardrobes[id];
    const asked = new Set(Object.values(outfit));
    for (const item of catalog) if (asked.has(item.id)) inUse.add(item.source);
    // Until the clips are the next one's (followLeader)
    if (character.animated) inUse.add(character.animated.source);
  }
  releaseWuwaWardrobeModels(dressed, inUse);
}

// The body's clips are those of the model its face is of: a change of face is a change of clips
async function followLeader(
  id: string,
  character: StagedCharacter,
  leader: WuwaWardrobeModel | undefined,
): Promise<void> {
  if (character.animated) playGraph(character.animated.entity, undefined);
  character.animated = leader && {
    entity: leader.source.entity,
    assetId: leader.assetId,
    source: leader.source.id,
    clips: setFile(leader.clips) ? leader.clips : undefined,
  };
  const state = wuwaStage.getState();
  const playback = state.playback[id];
  wuwaStage.setState({
    clips: { ...state.clips, [id]: [] },
    playback: playback ? { ...state.playback, [id]: { ...playback, clip: '' } } : state.playback,
  });
  if (character.animated?.clips) await standInIdle(id, character, character.animated.clips);
}

function updatePartRow(id: string, part: string, change: Partial<WuwaPartRow>): void {
  const rows = wuwaStage.getState().parts[id];
  if (!rows) return;
  wuwaStage.setState({
    parts: {
      ...wuwaStage.getState().parts,
      [id]: rows.map((row) => (row.id === part ? { ...row, ...change } : row)),
    },
  });
}

function updateAttachmentRow(id: string, attachment: string, change: Partial<WuwaAttachmentRow>) {
  const rows = wuwaStage.getState().attachments[id];
  if (!rows) return;
  wuwaStage.setState({
    attachments: {
      ...wuwaStage.getState().attachments,
      [id]: rows.map((row) => (row.id === attachment ? { ...row, ...change } : row)),
    },
  });
}

function attachmentRow(attachment: WuwaAttachment): WuwaAttachmentRow {
  const weapon = attachment.states !== undefined;
  return {
    id: attachment.id,
    kind: attachment.kind,
    mesh: attachment.mesh,
    status: 'idle',
    // A weapon rests on its sheathed place, as the HGRP stage carries one on the back
    visible: weapon || wuwaShownAtRest(attachment),
    sheathed: weapon ? true : undefined,
  };
}

// Each attachment loads on its own: one that fails leaves the character and the others drawn
async function loadAttachment(
  id: string,
  character: StagedCharacter,
  attachmentId: string,
): Promise<void> {
  const { world, model } = character;
  const attachment = character.carried.find((entry) => entry.id === attachmentId);
  if (!attachment) return;
  updateAttachmentRow(id, attachment.id, { status: 'loading' });
  try {
    const { entity, preset } = await attachWuwaModel({
      world,
      host: character.entity,
      preset: character.preset,
      model,
      attachment,
      file: setFile,
    });
    // Taken off stage while it loaded: the carrier's removal did not reach it
    if (staged.get(id) !== character) {
      world.removeEntity(entity);
      return;
    }
    const replaces =
      attachment.kind === 'extra' && attachment.skinned ? wuwaReplacedSections(preset) : [];
    character.attachments.set(attachment.id, { entity, replaces });
    bindClips(id, character, attachment.id);
    updateAttachmentRow(id, attachment.id, { status: 'ready' });
    drawAttachment(id, attachment.id);
  } catch (error) {
    console.error(`[wuwa] ${id}: attachment ${attachment.id} failed to load`, error);
    updateAttachmentRow(id, attachment.id, { status: 'failed' });
  }
}

// Which of the character's clips show or hide an attachment it has loaded, or open it
function bindClips(id: string, character: StagedCharacter, attachment: string): void {
  const loaded = character.attachments.get(attachment);
  const { clipProps } = character;
  if (!loaded || !clipProps) return;
  const weapon = character.carried.find((entry) => entry.id === attachment)?.kind === 'weapon';
  setWuwaAttachmentClips(loaded.entity, {
    shownIn: clipProps.shownIn.get(attachment),
    hiddenIn: weapon ? clipProps.weaponHiddenIn : undefined,
  });
  if (weapon) setWuwaWeaponAttacks(loaded.entity, wuwaStage.getState().clips[id] ?? []);
}

// The props `clip` brings out are in place before it plays, so they show from its first frame
async function loadClipProps(id: string, character: StagedCharacter, clip: string): Promise<void> {
  const rows = wuwaStage.getState().attachments[id] ?? [];
  await Promise.all(
    rows.map(async ({ id: attachment, status }) => {
      const spans = character.clipProps?.shownIn.get(attachment);
      if (status !== 'idle' || !spans?.some((span) => span.clip === clip)) return;
      await loadAttachment(id, character, attachment);
    }),
  );
}

// What the attachment's row says, on its entity and on the parts it replaces
function drawAttachment(id: string, attachment: string): void {
  const loaded = staged.get(id)?.attachments.get(attachment);
  const row = wuwaStage.getState().attachments[id]?.find((entry) => entry.id === attachment);
  if (!loaded || !row) return;
  setWuwaAttachmentVisible(loaded.entity, row.visible);
  if (row.sheathed !== undefined) setWuwaSheathed(loaded.entity, row.sheathed);
  drawParts(id);
}

// One not loaded yet is fetched the first time it is shown, and takes the row's choices then
function setAttachmentVisible(id: string, attachment: string, visible: boolean): void {
  const character = staged.get(id);
  const row = wuwaStage.getState().attachments[id]?.find((entry) => entry.id === attachment);
  if (!character || !row) throw new Error(`[wuwa] ${id} carries no attachment "${attachment}"`);
  updateAttachmentRow(id, attachment, { visible });
  if (row.status === 'ready') drawAttachment(id, attachment);
  else if (visible && (row.status === 'idle' || row.status === 'failed')) {
    void loadAttachment(id, character, attachment);
  }
}

function setAttachmentSheathed(id: string, attachment: string, sheathed: boolean): void {
  const row = wuwaStage.getState().attachments[id]?.find((entry) => entry.id === attachment);
  if (row?.sheathed === undefined) throw new Error(`[wuwa] ${id}: ${attachment} is no weapon`);
  updateAttachmentRow(id, attachment, { sheathed });
  drawAttachment(id, attachment);
}
