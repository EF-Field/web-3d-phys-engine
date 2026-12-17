import {
  addHGRPCloud,
  AIR_WAVE_PARAMS,
  type AirSettings,
  type AirWaveSettings,
  type CloudSettings,
  hgrpAir,
  hgrpAirWaves,
  removeHGRPClouds,
  setHGRPAir,
  setHGRPAirWaves,
} from '../../stages/hgrp/air';
import { paramDefaults } from '@renderer/params/schema';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { AnimGraphComponent } from '@ecs/components/rendering/AnimGraphComponent';
import { ActiveCameraTag } from '@ecs/components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '@ecs/components/rendering/camera/Camera3DComponent';
import { CameraControlComponent } from '@ecs/components/rendering/camera/CameraControlComponent';
import { Entity } from '@ecs/core/ecs/Entity';
import { World } from '@ecs/core/ecs/World';
import { PROP_RATES, type PropRate } from '@ecs/systems/physics/props/protocol';
import { PropWorldSystem } from '@ecs/systems/physics/props/main/PropWorldSystem';
import type { WebGPURenderSystem } from '@ecs/systems/rendering/WebGPURenderSystem';
import { isMobileDevice } from '@ecs/utils/platform';
import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { Game } from '../../game/Game';
import type { GameLoop } from '../../game/GameLoop';
import { extractLights } from '@ecs/systems/rendering/lightExtraction';
import { AnimationClip } from '@animation/clip/types';
import { createStore } from 'zustand/vanilla';
import { GLTFModel } from '@renderer/assets/GltfModel';
import { hgrpRefreshPermutation, HGRPMaterialDescriptor } from '@hgrp/render/material/descriptor';
import {
  HGRP_DEBUG_CHANNELS,
  HGRP_DEBUG_SLOTS,
  HGRP_DEBUG_TERMS,
} from '@hgrp/render/material/debugView';
import { hgrpMaterialTunables } from '@hgrp/render/material/gui';
import {
  applyHGRPShading,
  hgrpMaterialsOf,
  hgrpShadingDiffers,
  type HGRPShadingState,
  snapshotHGRPShading,
} from '@hgrp/render/material/shadingState';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import { bloomSettings } from '@renderer/webGPU/renderer/passes/BloomPass';
import { requestFrameHold } from '@renderer/webGPU/renderer/passes/DebugViewPass';
import { tonemapSettings } from '@renderer/webGPU/renderer/passes/TonemapPass';
import { sceneEnvironment } from '@renderer/webGPU/renderer/sceneEnvironment';
import {
  HGRP_HDRIS,
  hgrpEnvironment,
  selectHGRPEnvironment,
  setHGRPSky,
} from '../../stages/hgrp/environment';
import { hgrpWeather, hgrpWind } from '../../stages/hgrp/weather';
import {
  addHGRPAttractor,
  type AttractorSettings,
  FIELD_VIEW_PARAMS,
  type FieldViewSettings,
  hgrpAttractorCount,
  hgrpFieldViews,
  removeHGRPAttractors,
  setHGRPFieldView,
} from '../../stages/hgrp/attractors';
import {
  addHGRPLauncher,
  hgrpLaunchers,
  type LauncherSettings,
  removeHGRPLaunchers,
} from '../../stages/hgrp/launchers';
import {
  hgrpStrikeView,
  setHGRPStrikeView,
  STRIKE_VIEW_PARAMS,
  type StrikeViewSettings,
} from '../../stages/hgrp/strikeView';
import type { WeatherComponent } from '@ecs/components/environment/WeatherComponent';
import { HGRP_SCENERY, type HGRPSceneryId, selectHGRPScenery } from '../../stages/hgrp/scenery';
import {
  addHGRPEnemy,
  type EnemySettings,
  hgrpDefaultEnemy,
  hgrpEnemies,
  hgrpEnemyLoads,
  hgrpEnemyModels,
  type HGRPEnemyModel,
  onHGRPEnemiesChange,
  readHGRPEnemies,
  removeHGRPEnemies,
} from '../../stages/hgrp/enemies';
import {
  addHGRPCubes,
  addHGRPLeafPile,
  type CubeSettings,
  type FireSettings,
  hgrpCubes,
  hgrpLeafPiles,
  lightHGRPFire,
  removeHGRPCubes,
  removeHGRPLeafPiles,
  setHGRPCube,
} from '../../stages/hgrp/props';
import {
  hgrpLeafFall,
  hgrpLeafFallStats,
  hgrpLeafLookParams,
  type LeafFallSettings,
  type LeafFallStats,
  setHGRPLeafFall,
} from '../../stages/hgrp/leafFall';
import type { ProceduralParams } from '@renderer/material/procedural';
import { SCENE_LIGHT_CAPACITY } from '@renderer/webGPU/renderer/sceneLights';
import { countHGRPLights } from '@hgrp/render/lights';
import { hgrpRenderSettings } from '../../stages/hgrp/renderSettings';
import { DEBUG_VIEW_MODES, sceneSettings } from '@renderer/webGPU/renderer/sceneSettings';
import {
  applyAllHGRPPlacements,
  setHGRPStageScale,
  applyHGRPPlacement,
  hgrpStage,
  HGRPStageCharacter,
  isHGRPCharacterLoading,
  onHGRPLoadProgress,
  onHGRPStageChange,
  resetHGRPPlacement,
  setHGRPCharacterVisible,
  setHGRPWeapon,
  setHGRPMaxPotential,
  setHGRPWeaponRefined,
  hgrpOnStage,
  hgrpCharacterName,
  hgrpContent,
} from '../../stages/hgrp/characters';
import { ensureHGRPClip, hasHGRPAvatar, type HGRPLoadProgress } from '@hgrp/prefabs/character';
import { setHGRPWeaponVisible } from '@hgrp/prefabs/weapon';
import type { HGRPClipBrowse } from '@hgrp/formats/clips';
import type { HGRPClipSource } from '@hgrp/assets/sources';
import {
  focusedHGRPCharacter,
  focusHGRPCharacter,
  onHGRPFocusChange,
} from '../../stages/hgrp/focus';
import { applyFloorSettings, floorSettings } from '../../stages/backdrop';
import {
  HGRP_LIGHT_PAGES,
  hgrpLightRig,
  hgrpLoadedLightCount,
  setHGRPLightPage,
} from '../../stages/hgrp/lightPage';
import {
  applyLookPreset,
  exportLook,
  HGRPLookPreset,
  importLook,
  lookPresets,
  onLookPresetsChange,
  removeLookPreset,
  saveLookPreset,
} from '../../stages/hgrp/lookPresets';
import {
  chooseHGRPClipState,
  hgrpClipStates,
  hgrpPlaybackLoops,
  hgrpPlayingNow,
  pickHGRPPlayingClip,
  playHGRPClip,
  setHGRPPlaying,
  applyHGRPClipCloth,
} from '@hgrp/prefabs/animator';
import type { HGRPPortrait } from '@hgrp/assets/roster';
import { hgrpPlayingClip } from '@hgrp/prefabs/clipEffects';
import {
  attachHGRPMmdMotion,
  type HGRPMmdBakeSettings,
  type HGRPMmdMotion,
} from '@hgrp/prefabs/mmdMotion';
import {
  canControlHGRPCharacter,
  enterHGRPControl,
  exitHGRPControl,
  hgrpBodyTypes,
  hgrpNeedsBodyType,
  previewHGRPSkills,
  releaseHGRPCharacter,
  setHGRPFirstPerson,
  setHGRPFreeCamera,
  setHGRPTimeScale,
  setHGRPTimeStopped,
  hgrpFirstPerson,
  hgrpFreeCamera,
  hgrpControlled,
  hgrpControlLoading,
  type HGRPControlLoad,
  hgrpSquad,
  onHGRPControlChange,
  onHGRPControlLoading,
  switchHGRPControl,
} from '../../stages/hgrp/control';
import {
  enterHGRPPreviewEyes,
  followHGRPPreviewEyes,
  hgrpPreviewEyes,
  leaveHGRPPreviewEyes,
} from '../../stages/hgrp/previewEyes';
import { cameraViews } from '../camera/views';
import type { Text } from '../i18n/text';
import { frameSampleStore } from './frameSample';
import { motionFileId } from './motionFile';
import { keepEqual } from './keepEqual';
import { connectPreferences } from './preferences';
import { isUIHidden, onUIHiddenChange, setUIHidden } from '../visibility';

const INSPECTOR_TABS = [
  'stage',
  'character',
  'camera',
  'scene',
  'physics',
  'mmd',
  'debug',
] as const;
export type InspectorTabId = (typeof INSPECTOR_TABS)[number];

function isInspectorTab(value: unknown): value is InspectorTabId {
  return (INSPECTOR_TABS as readonly unknown[]).includes(value);
}

export interface WorkbenchCharacter {
  assetId: string;
  // The character folder; `name` is what the game calls it (the folder where it names none)
  label: string;
  name: Text;
  portrait: HGRPPortrait | undefined;
  onStage: boolean;
  loading: boolean;
  focused: boolean;
  hasWeapons: boolean;
  weaponVisible: boolean;
}

export interface WorkbenchClip {
  name: string;
  folder: string;
  duration?: number;
  own: boolean;
  drivesBody: boolean;
  humanoid: boolean;
  // A humanoid clip on a character without an Avatar: only the secondary bones move
  bodyStill: boolean;
  browse: HGRPClipBrowse;
}

// Time is not part of it: the playhead moves every frame and has its own subscription
// (`playhead`), so a playing clip re-renders the timeline, not the workbench
export interface WorkbenchPlayback {
  clip: string;
  // The Animator states that share the clip with different effects, and the one it plays as;
  // fewer than two leave nothing to choose
  states: string[];
  state: number;
  playing: boolean;
  loop: boolean;
  speed: number;
  duration: number;
}

// Control mode (stages/hgrp/control.ts) as the camera tab offers it for the subject
export interface WorkbenchControl {
  // The character under control and its locomotion set; undefined outside control mode
  controlled: { assetId: string; name: Text; bodyType: string } | undefined;
  // Whether the subject can be put under control, and the locomotion sets to choose from for
  // a subject whose battle data does not name its body type (empty when it does)
  available: boolean;
  bodyTypes: string[];
  // The squad in control mode, in the order its keys number it; empty outside control mode
  squad: {
    assetId: string;
    name: Text;
    portrait: HGRPPortrait | undefined;
    leader: boolean;
  }[];
  // Whether time is stopped (control mode only), and whether the camera has left the character
  // for the orbit camera meanwhile
  timeStopped: boolean;
  freeCamera: boolean;
  // How fast time runs against real time (control mode only)
  timeScale: number;
}

export interface WorkbenchLayoutState {
  topBarOpen: boolean;
  rosterOpen: boolean;
  transportOpen: boolean;
  inspectorOpen: boolean;
  inspectorTab: InspectorTabId;
  fpsVisible: boolean;
  frameCap: FrameCap;
  // Ticks a simulated second the loose props are stepped at
  physicsRate: PropRate;
  pixelRatio: PixelRatio;
  // The bone cloth under clips borrowed from another character (own clips never simulate it)
  clothOwnClips: boolean;
  clothBorrowedClips: boolean;
  stateMachineOpen: boolean;
}

/** The render frame rate cap; 0 renders at the display's own rate. */
export type FrameCap = 0 | 30 | 60;

export const FRAME_CAPS: readonly FrameCap[] = [30, 60, 0];

/** Canvas pixels per CSS pixel; 0 is the device's own ratio. */
export type PixelRatio = 0 | 0.5 | 0.75 | 1 | 1.5 | 2;

export const PIXEL_RATIOS: readonly PixelRatio[] = [0.5, 0.75, 1, 1.5, 2, 0];

const LAYOUT_STORAGE_KEY = 'hgrp-workbench-layout-v2';

function layoutDefaults(): WorkbenchLayoutState {
  return {
    topBarOpen: true,
    rosterOpen: true,
    transportOpen: true,
    inspectorOpen: false,
    inspectorTab: 'stage',
    fpsVisible: true,
    frameCap: 0,
    physicsRate: 30,
    // A phone's native ratio (3 on most) draws more pixels than a desktop 1080p screen
    pixelRatio: isMobileDevice() ? 2 : 0,
    // Off until the user turns it on: the cloth is a GPU pass of its own, which a phone cannot
    // spare
    clothOwnClips: false,
    clothBorrowedClips: false,
    stateMachineOpen: true,
  };
}

function readLayoutMemory(): WorkbenchLayoutState {
  const defaults = layoutDefaults();
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<WorkbenchLayoutState>;
    return {
      topBarOpen: typeof parsed.topBarOpen === 'boolean' ? parsed.topBarOpen : defaults.topBarOpen,
      rosterOpen: typeof parsed.rosterOpen === 'boolean' ? parsed.rosterOpen : defaults.rosterOpen,
      transportOpen:
        typeof parsed.transportOpen === 'boolean' ? parsed.transportOpen : defaults.transportOpen,
      inspectorOpen:
        typeof parsed.inspectorOpen === 'boolean' ? parsed.inspectorOpen : defaults.inspectorOpen,
      inspectorTab: isInspectorTab(parsed.inspectorTab)
        ? parsed.inspectorTab
        : defaults.inspectorTab,
      fpsVisible: typeof parsed.fpsVisible === 'boolean' ? parsed.fpsVisible : defaults.fpsVisible,
      frameCap: FRAME_CAPS.includes(parsed.frameCap as FrameCap)
        ? (parsed.frameCap as FrameCap)
        : defaults.frameCap,
      physicsRate: PROP_RATES.includes(parsed.physicsRate as PropRate)
        ? (parsed.physicsRate as PropRate)
        : defaults.physicsRate,
      pixelRatio: PIXEL_RATIOS.includes(parsed.pixelRatio as PixelRatio)
        ? (parsed.pixelRatio as PixelRatio)
        : defaults.pixelRatio,
      clothOwnClips:
        typeof parsed.clothOwnClips === 'boolean' ? parsed.clothOwnClips : defaults.clothOwnClips,
      clothBorrowedClips:
        typeof parsed.clothBorrowedClips === 'boolean'
          ? parsed.clothBorrowedClips
          : defaults.clothBorrowedClips,
      stateMachineOpen:
        typeof parsed.stateMachineOpen === 'boolean'
          ? parsed.stateMachineOpen
          : defaults.stateMachineOpen,
    };
  } catch {
    return defaults;
  }
}

function writeLayoutMemory(layout: WorkbenchLayoutState): void {
  try {
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // storage unavailable: arrangement persists for the session
  }
}

// The workbench as React sees it: a projection of the stage modules (the source of truth) plus
// the state the UI owns itself (layout, dialogs, load toasts). Components select the slice they
// show; `patch` keeps every unchanged slice's identity, so a change re-renders only the
// components whose slice it changed.
export interface WorkbenchState {
  characters: WorkbenchCharacter[];
  subjectId: string | undefined;
  // The subject's folder (file names) and its name (what the UI shows); undefined without one
  subjectLabel: string;
  subjectName: Text | undefined;
  clips: WorkbenchClip[];
  playback: WorkbenchPlayback;
  control: WorkbenchControl;
  looks: HGRPLookPreset[];
  activeLookId: string;
  cameraLocked: boolean;
  hidden: boolean;
  shortcutsOpen: boolean;
  settingsOpen: boolean;
  aboutOpen: boolean;
  layout: WorkbenchLayoutState;
  loads: WorkbenchLoad[];
  // What entering control mode is loading, per squad member; undefined when it loads nothing
  controlLoad: readonly HGRPControlLoad[] | undefined;
  // Counts saved, reset and imported material overrides: the descriptors they edit are not
  // part of the projection
  materialEdits: number;
}

export interface WorkbenchLoad {
  assetId: string;
  name: Text;
  progress: HGRPLoadProgress;
}

const presetBaselines = new Map<string, HGRPShadingState>();

let connectedWorld: World | undefined;
let connectedLoop: GameLoop | undefined;
// The store is connected to the world once, at boot: a copy of it swapped in by a hot update would
// hold none, and every action of the panels on it would do nothing. An update reaching it
// reloads the page instead
import.meta.hot?.accept(() => location.reload());
// The About notice opens by itself until a visitor has closed it once (NOTICE_STORAGE_KEY); with
// storage unavailable it opens on every visit, which errs on the side of showing the disclaimer
const NOTICE_STORAGE_KEY = 'hgrp.notice-acknowledged.v1';

const NO_PLAYBACK: WorkbenchPlayback = {
  clip: '',
  states: [],
  state: 0,
  playing: false,
  loop: true,
  speed: 1,
  duration: 0,
};

// Empty until connectHGRPWorkbench reads the stage: nothing is read at import time, when the
// stage modules may not have been evaluated yet
export const workbench = createStore<WorkbenchState>()(() => ({
  characters: [],
  subjectId: undefined,
  subjectLabel: '',
  subjectName: undefined,
  clips: [],
  playback: NO_PLAYBACK,
  control: {
    controlled: undefined,
    available: false,
    bodyTypes: [],
    squad: [],
    timeStopped: false,
    freeCamera: false,
    timeScale: 1,
  },
  looks: [],
  activeLookId: 'studio',
  cameraLocked: false,
  hidden: false,
  shortcutsOpen: false,
  settingsOpen: false,
  aboutOpen: false,
  layout: readLayoutMemory(),
  loads: [],
  controlLoad: undefined,
  materialEdits: 0,
}));

export function getWorkbenchState(): WorkbenchState {
  return workbench.getState();
}

function patch(next: Partial<WorkbenchState>): void {
  const current = workbench.getState();
  const changed: Partial<WorkbenchState> = {};
  let any = false;
  for (const key of Object.keys(next) as (keyof WorkbenchState)[]) {
    const value = keepEqual(current[key], next[key]);
    if (value !== current[key]) {
      (changed as Record<string, unknown>)[key] = value;
      any = true;
    }
  }
  if (any) workbench.setState(changed);
}

export function getWorkbenchWorld(): World | undefined {
  return connectedWorld;
}

export function getWorkbenchLoop(): GameLoop | undefined {
  return connectedLoop;
}

export function subjectHGRPCharacter(): HGRPStageCharacter | undefined {
  return focusedHGRPCharacter() ?? hgrpStage.characters.find(hgrpOnStage);
}

function playbackOf(character: HGRPStageCharacter | undefined): AnimGraphComponent | undefined {
  return character?.entity?.tryGetComponent(AnimGraphComponent);
}

export function animationClipsOf(assetId: string): AnimationClip[] {
  const model = assetRegistry.getAssetDescriptor<'gltf'>(assetId)?.rawData as GLTFModel | undefined;
  return model?.animations ?? [];
}

function clipFolderLabel(clip: HGRPClipSource): string {
  if (clip.own) return 'own';
  const slash = clip.name.lastIndexOf('/');
  return slash >= 0 ? clip.name.slice(0, slash) : 'shared';
}

function readPlayback(): WorkbenchPlayback {
  const subject = subjectHGRPCharacter();
  const playback = playbackOf(subject);
  if (!subject || !playback) {
    return NO_PLAYBACK;
  }
  const playing = hgrpPlayingNow(subject);
  const clip = playing?.clip.name ?? '';
  const duration =
    subject.source.clips.find((entry) => entry.name === clip)?.duration ??
    playing?.clip.duration ??
    0;
  const { names, chosen, distinct } = hgrpClipStates(subject, clip);
  return {
    clip,
    states: distinct ? names : [],
    state: chosen,
    playing: playback.playing,
    loop: hgrpPlaybackLoops(subject),
    speed: playback.speed,
    duration,
  };
}

function readControl(subject: HGRPStageCharacter | undefined): WorkbenchControl {
  const controlled = hgrpControlled();
  return {
    controlled: controlled && {
      assetId: controlled.character.assetId,
      name: hgrpCharacterName(controlled.character),
      bodyType: controlled.bodyType,
    },
    available: subject !== undefined && canControlHGRPCharacter(subject),
    bodyTypes: subject && hgrpNeedsBodyType(subject) ? hgrpBodyTypes(subject) : [],
    squad: readSquad(),
    timeStopped: connectedWorld?.isTimeStopped() ?? false,
    freeCamera: hgrpFreeCamera(),
    timeScale: connectedWorld?.getTimeScale() ?? 1,
  };
}

function readSquad(): WorkbenchControl['squad'] {
  const squad = hgrpSquad();
  if (!squad) return [];
  return squad.members.map((member, index) => ({
    assetId: member.assetId,
    name: hgrpCharacterName(member),
    portrait: member.identity?.portrait,
    leader: index === squad.leader,
  }));
}

type StageProjection = Pick<
  WorkbenchState,
  'characters' | 'subjectId' | 'subjectLabel' | 'subjectName' | 'clips' | 'playback' | 'control'
>;

function readStage(): StageProjection {
  const focused = focusedHGRPCharacter();
  const subject = subjectHGRPCharacter();
  return {
    characters: hgrpStage.characters.map((character) => ({
      assetId: character.assetId,
      label: character.label,
      name: hgrpCharacterName(character),
      portrait: character.identity?.portrait,
      onStage: hgrpOnStage(character),
      loading: isHGRPCharacterLoading(character),
      focused: character === focused,
      hasWeapons: character.weapon !== undefined,
      weaponVisible: character.weaponVisible,
    })),
    subjectId: subject?.assetId,
    subjectLabel: subject?.label ?? '',
    subjectName: subject && hgrpCharacterName(subject),
    clips: subject
      ? subject.source.clips.map((clip) => ({
          name: clip.name,
          folder: clipFolderLabel(clip),
          duration: clip.duration,
          own: clip.own,
          drivesBody: clip.drivesBody,
          humanoid: clip.humanoid,
          bodyStill: clip.humanoid && !hasHGRPAvatar(subject),
          browse: clip.browse,
        }))
      : [],
    playback: readPlayback(),
    control: readControl(subject),
  };
}

// Re-reads what the stage modules own; called after anything that changed it
function refreshStage(): void {
  if (connectedWorld && !hgrpControlled()) {
    followHGRPPreviewEyes(connectedWorld, subjectHGRPCharacter());
  }
  patch(readStage());
}

function refreshLooks(): void {
  patch({ looks: lookPresets() });
}

export function connectHGRPWorkbench(world: World): () => void {
  connectedWorld = world;
  connectedLoop = Game.getInstance().getGameLoop();
  connectPreferences(getActiveCameraComponents);
  const layout = readLayoutMemory();
  connectedLoop.setRenderFrameRate(layout.frameCap);
  const props = propWorldOf(world);
  if (props) props.rate = layout.physicsRate;
  renderSystemOf(world)?.setPixelRatio(layout.pixelRatio || undefined);
  for (const character of hgrpStage.characters) {
    character.ownClipCloth = layout.clothOwnClips;
    character.borrowedClipCloth = layout.clothBorrowedClips;
  }
  patch({
    ...readStage(),
    looks: lookPresets(),
    cameraLocked: cameraViews().isLocked(),
    hidden: isUIHidden(),
    layout,
    aboutOpen: !noticeAcknowledged(),
    controlLoad: hgrpControlLoading(),
  });

  const unsubs = [
    onHGRPStageChange(refreshStage),
    onHGRPFocusChange(refreshStage),
    onHGRPControlChange(() => {
      const entered = !workbench.getState().control.controlled;
      refreshStage();
      // Control mode plays in the whole view: entering it, by any path, puts the inspector away
      if (entered && workbench.getState().control.controlled) setInspectorOpen(false);
    }),
    onLookPresetsChange(refreshLooks),
    onUIHiddenChange(() => patch({ hidden: isUIHidden() })),
    cameraViews().onChange(() => patch({ cameraLocked: cameraViews().isLocked() })),
    onHGRPLoadProgress(scheduleLoadRefresh),
    onHGRPControlLoading(scheduleControlLoadRefresh),
  ];

  return () => {
    for (const off of unsubs) off();
    cancelAnimationFrame(loadFrame);
    cancelAnimationFrame(controlLoadFrame);
    loadFrame = 0;
    controlLoadFrame = 0;
    connectedWorld = undefined;
    connectedLoop = undefined;
  };
}

// ---- Load progress ----

let loadFrame = 0;

// The stage reports every received chunk; the display needs at most one update per frame
function scheduleLoadRefresh(): void {
  if (loadFrame) return;
  loadFrame = requestAnimationFrame(() => {
    loadFrame = 0;
    patch({
      loads: [
        ...hgrpStage.characters.flatMap((character) => {
          const progress = character.loadProgress;
          return progress
            ? [{ assetId: character.assetId, name: hgrpCharacterName(character), progress }]
            : [];
        }),
        // Apart from the characters': one standing in for an enemy is not its roster entry
        ...hgrpEnemyLoads().map((load) => ({ ...load, assetId: `enemy:${load.assetId}` })),
      ],
    });
  });
}

// ---- Control mode load ----

let controlLoadFrame = 0;

// Every clip and effect that arrives reports; the display needs at most one update per frame
function scheduleControlLoadRefresh(): void {
  if (controlLoadFrame) return;
  controlLoadFrame = requestAnimationFrame(() => {
    controlLoadFrame = 0;
    patch({ controlLoad: hgrpControlLoading() });
  });
}

// ---- Playhead ----

// The animation system owns the clock, sampled once per frame while something displays it. The
// same sample notices playback the system changed on its own (a one-shot clip stopping at its
// end, an entrance handing over to its idle), which no action reports.
function samplePlayhead(): number {
  patch({ playback: readPlayback() });
  const subject = subjectHGRPCharacter();
  return (subject && hgrpPlayingNow(subject)?.time) ?? 0;
}

export const playhead = frameSampleStore(samplePlayhead);

// ---- View orientation ----

/** The active camera's screen axes in world space (unit): right, and up. */
export interface ViewBasis {
  right: [number, number, number];
  up: [number, number, number];
}

const FRONT_VIEW: ViewBasis = { right: [1, 0, 0], up: [0, 1, 0] };

// Rounded so a camera at rest, or turning by less than the gizmo can show, stores no new sample
const roundAxis = (m: Float32Array, i: number): [number, number, number] => [
  Math.round(m[i] * 1000) / 1000,
  Math.round(m[i + 4] * 1000) / 1000,
  Math.round(m[i + 8] * 1000) / 1000,
];

function sampleViewBasis(): ViewBasis {
  const view = getActiveCameraComponents()?.camera.getViewMatrix();
  // The view matrix's rows are the camera's axes: row 0 right, row 1 up
  return view ? { right: roundAxis(view, 0), up: roundAxis(view, 1) } : FRONT_VIEW;
}

export const viewBasis = frameSampleStore(sampleViewBasis);

/** Looks at the subject from the end of a world axis: the camera moves out along it. */
export function viewFromAxis(direction: [number, number, number]): void {
  const views = cameraViews();
  if (!views.isOrbiting()) return;
  if (direction[1] !== 0) {
    views.setPose({ elevation: (Math.sign(direction[1]) * Math.PI) / 2 });
  } else {
    views.setPose({ azimuth: Math.atan2(direction[0], direction[2]), elevation: 0 });
  }
}

// Radians per px a drag across the view gizmo turns the camera
const GIZMO_ORBIT_RATE = 0.01;

/** Turns the orbit camera as a drag across the canvas would. */
export function orbitCameraBy(dx: number, dy: number): void {
  const views = cameraViews();
  const goal = views.current();
  if (!goal || !views.isOrbiting()) return;
  views.setPose({
    azimuth: goal.azimuth - dx * GIZMO_ORBIT_RATE,
    elevation: goal.elevation + dy * GIZMO_ORBIT_RATE,
  });
}

export function notifyInspectorChange(): void {
  refreshStage();
}

// ---- Layout actions ----

function setLayout(change: Partial<WorkbenchLayoutState>): void {
  const layout = { ...workbench.getState().layout, ...change };
  writeLayoutMemory(layout);
  patch({ layout });
}

export function setTopBarOpen(open: boolean): void {
  setLayout({ topBarOpen: open });
}

export function setRosterOpen(open: boolean): void {
  setLayout({ rosterOpen: open });
}

export function setTransportOpen(open: boolean): void {
  setLayout({ transportOpen: open });
}

export function setStateMachineOpen(open: boolean): void {
  setLayout({ stateMachineOpen: open });
}

export function toggleStateMachine(): void {
  setStateMachineOpen(!workbench.getState().layout.stateMachineOpen);
}

export function setFpsVisible(visible: boolean): void {
  setLayout({ fpsVisible: visible });
}

export function setFrameCap(cap: FrameCap): void {
  connectedLoop?.setRenderFrameRate(cap);
  setLayout({ frameCap: cap });
}

function propWorldOf(world: World | undefined): PropWorldSystem | undefined {
  return (
    world?.getSystem<PropWorldSystem>(PropWorldSystem.systemName, SystemPriorities.RENDER) ??
    undefined
  );
}

function renderSystemOf(world: World | undefined): WebGPURenderSystem | undefined {
  return (
    world?.getSystem<WebGPURenderSystem>('WebGPURenderSystem', SystemPriorities.RENDER) ?? undefined
  );
}

export function setPixelRatio(ratio: PixelRatio): void {
  renderSystemOf(connectedWorld)?.setPixelRatio(ratio || undefined);
  setLayout({ pixelRatio: ratio });
}

export function setOwnClipCloth(on: boolean): void {
  for (const character of hgrpStage.characters) {
    character.ownClipCloth = on;
    applyHGRPClipCloth(character);
  }
  setLayout({ clothOwnClips: on });
}

export function setBorrowedClipCloth(on: boolean): void {
  for (const character of hgrpStage.characters) {
    character.borrowedClipCloth = on;
    applyHGRPClipCloth(character);
  }
  setLayout({ clothBorrowedClips: on });
}

export function setPhysicsRate(rate: PropRate): void {
  const props = propWorldOf(connectedWorld);
  if (props) props.rate = rate;
  setLayout({ physicsRate: rate });
}

/** Puts the rendering's share of the settings back to their defaults. */
export function resetDisplayLayout(): void {
  const defaults = layoutDefaults();
  setPixelRatio(defaults.pixelRatio);
  setFrameCap(defaults.frameCap);
  setPhysicsRate(defaults.physicsRate);
  setFpsVisible(defaults.fpsVisible);
}

export function resetClipCloth(): void {
  const defaults = layoutDefaults();
  setOwnClipCloth(defaults.clothOwnClips);
  setBorrowedClipCloth(defaults.clothBorrowedClips);
}

export function setInspectorOpen(open: boolean): void {
  setLayout({ inspectorOpen: open });
}

export function collapseAllPanels(): void {
  setLayout({ topBarOpen: false, rosterOpen: false, transportOpen: false, inspectorOpen: false });
}

function noticeAcknowledged(): boolean {
  try {
    return localStorage.getItem(NOTICE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

// `remember: false` closes the notice for this page only: an automated capture hides it
// without acknowledging it for the visitor
export function setAboutOpen(
  open: boolean,
  { remember = true }: { remember?: boolean } = {},
): void {
  if (!open && remember) {
    try {
      localStorage.setItem(NOTICE_STORAGE_KEY, '1');
    } catch {
      // storage unavailable: the notice shows again next visit
    }
  }
  patch({ aboutOpen: open });
}

export function setShortcutsOpen(open: boolean): void {
  patch({ shortcutsOpen: open });
}

export function setSettingsOpen(open: boolean): void {
  patch({ settingsOpen: open });
}

export function toggleShortcuts(): void {
  setShortcutsOpen(!workbench.getState().shortcutsOpen);
}

export function toggleInspector(): void {
  setInspectorOpen(!workbench.getState().layout.inspectorOpen);
}

export function setInspectorTab(tab: InspectorTabId): void {
  setLayout({ inspectorOpen: true, inspectorTab: tab });
}

// ---- Showcase & Character actions ----

async function putOnStage(character: HGRPStageCharacter): Promise<boolean> {
  if (!connectedWorld) return false;
  try {
    await setHGRPCharacterVisible(connectedWorld, character, true);
    return true;
  } catch (error) {
    console.error(`[hgrp-ui] ${character.label} failed to load:`, error);
    return false;
  }
}

export async function showCharacter(assetId: string): Promise<void> {
  const character = hgrpStage.characters.find((entry) => entry.assetId === assetId);
  if (!character) return;
  if (!hgrpOnStage(character) && !(await putOnStage(character))) return;
  focusHGRPCharacter(assetId);
}

/** The character alone on stage: the others are taken off (and unloaded) before it loads. */
export async function showCharacterAlone(assetId: string): Promise<void> {
  for (const other of hgrpStage.characters) {
    if (other.assetId !== assetId && hgrpOnStage(other)) {
      await toggleCharacterOnStage(other.assetId, false);
    }
  }
  await showCharacter(assetId);
}

export async function toggleCharacterOnStage(assetId: string, visible: boolean): Promise<void> {
  const character = hgrpStage.characters.find((entry) => entry.assetId === assetId);
  if (!character || !connectedWorld) return;
  // A character switched on takes the frame from the home angles, wherever the camera was
  // turned, so it is never added off screen or seen from behind
  if (visible) {
    if (await putOnStage(character)) {
      focusHGRPCharacter(assetId, false);
      cameraViews().focus({ resetAngles: true });
    }
    return;
  }
  if (focusedHGRPCharacter() === character) {
    focusHGRPCharacter(undefined, false);
  }
  releaseControlOf(character);
  await setHGRPCharacterVisible(connectedWorld, character, false);
}

export function toggleCharacterWeapon(assetId: string): void {
  const character = hgrpStage.characters.find((entry) => entry.assetId === assetId);
  if (!character) return;
  setHGRPWeaponVisible(character, !character.weaponVisible);
  refreshStage();
}

// Mount another weapon of the character's slot type
export async function selectCharacterWeapon(
  character: HGRPStageCharacter,
  weaponId: string,
): Promise<void> {
  if (!connectedWorld) return;
  try {
    await setHGRPWeapon(connectedWorld, character, weaponId);
  } catch (error) {
    console.warn(`[hgrp] ${character.label}: weapon ${weaponId} not mounted`, error);
  }
  refreshStage();
}

// Show the character's weapon in its max-refinement variant, or back in its base one
export async function setCharacterWeaponRefined(
  character: HGRPStageCharacter,
  refined: boolean,
): Promise<void> {
  if (!connectedWorld) return;
  try {
    await setHGRPWeaponRefined(connectedWorld, character, refined);
  } catch (error) {
    console.warn(`[hgrp] ${character.label}: weapon refinement not switched`, error);
  }
  refreshStage();
}

// Unlock or lock the character's max potential (its CharacterNPR_VFX layer and potential effects)
export async function setCharacterMaxPotential(
  character: HGRPStageCharacter,
  on: boolean,
): Promise<void> {
  if (!connectedWorld) return;
  await setHGRPMaxPotential(connectedWorld, character, on);
  refreshStage();
}

export async function selectClipForCharacter(
  character: HGRPStageCharacter,
  name: string,
): Promise<void> {
  if (!playbackOf(character)) return;
  try {
    await ensureHGRPClip(hgrpContent(), character, name);
    releaseControlOf(character);
    playHGRPClip(character, name);
    setHGRPPlaying(character, true);
    // A skill's clip plays the skill's effects once they have loaded (the first time, a moment
    // after the clip starts)
    if (connectedWorld) {
      previewHGRPSkills(connectedWorld, character, name).catch((error: unknown) => {
        console.error(`[hgrp] ${character.label}: skill effects not attached`, error);
      });
    }
    refreshStage();
  } catch (error) {
    console.error(error);
  }
}

/** Bakes a VMD file onto the subject and plays it, looping. */
export async function playSubjectMmdMotion(
  file: File,
  settings?: HGRPMmdBakeSettings,
): Promise<HGRPMmdMotion> {
  const subject = subjectHGRPCharacter();
  if (!subject) throw new Error('no character selected');
  const buffer = await file.arrayBuffer();
  const motion = attachHGRPMmdMotion(subject, buffer, await motionFileId(buffer), settings);
  releaseControlOf(subject);
  playHGRPClip(subject, motion.clip, { loop: true });
  setHGRPPlaying(subject, true);
  refreshStage();
  return motion;
}

export async function selectSubjectClip(name: string): Promise<void> {
  const subject = subjectHGRPCharacter();
  if (!subject) return;
  await selectClipForCharacter(subject, name);
}

/** Plays the subject's clip as the n-th of the states that share it. */
export function selectClipState(index: number): void {
  const subject = subjectHGRPCharacter();
  if (!subject) return;
  releaseControlOf(subject);
  chooseHGRPClipState(subject, hgrpPlayingClip(subject), index);
  refreshStage();
}

// ---- Control mode ----

// Control mode plays the character's locomotion: whatever gives it another graph ends it first
function releaseControlOf(character: HGRPStageCharacter): void {
  if (connectedWorld) releaseHGRPCharacter(connectedWorld, character);
}

/**
 * Puts the subject under the player's control, moving with its body type's locomotion set;
 * `bodyType` for a subject without battle data.
 */
export async function enterControl(bodyType?: string): Promise<void> {
  const subject = subjectHGRPCharacter();
  if (!subject || !connectedWorld) return;
  try {
    await enterHGRPControl(connectedWorld, subject, bodyType);
  } catch (error) {
    console.error(error);
  }
}

export function exitControl(): void {
  if (connectedWorld) exitHGRPControl(connectedWorld);
}

export function isControlling(): boolean {
  return hgrpControlled() !== undefined;
}

/** Stops or resumes time in control mode; the camera stays free. */
export function toggleTimeStop(): void {
  if (connectedWorld) setHGRPTimeStopped(connectedWorld, !connectedWorld.isTimeStopped());
}

/** The time scales control mode offers, slowest first. */
export const TIME_SCALES = [0.1, 0.25, 0.5, 1, 1.5, 2] as const;

/** Sets how fast time runs in control mode. */
export function setTimeScale(scale: number): void {
  if (connectedWorld) setHGRPTimeScale(connectedWorld, scale);
}

/** Moves the time scale `steps` entries along TIME_SCALES, stopping at either end. */
export function stepTimeScale(steps: number): void {
  if (!connectedWorld) return;
  const current = connectedWorld.getTimeScale();
  const index = TIME_SCALES.findIndex((scale) => scale >= current);
  const from = index < 0 ? TIME_SCALES.length - 1 : index;
  const to = Math.min(TIME_SCALES.length - 1, Math.max(0, from + steps));
  setHGRPTimeScale(connectedWorld, TIME_SCALES[to]);
}

export function isTimeStopped(): boolean {
  return isControlling() && (connectedWorld?.isTimeStopped() ?? false);
}

/** While time is stopped, frees the camera from the character or gives it back. */
export function toggleFreeCamera(): void {
  if (connectedWorld) setHGRPFreeCamera(connectedWorld, !hgrpFreeCamera());
}

/** Whether the camera sees from the character's eyes; under control the wheel changes it too. */
export function isFirstPerson(): boolean {
  return hgrpPreviewEyes() || (!!connectedWorld && hgrpFirstPerson(connectedWorld));
}

/** Whether the camera can go to a character's eyes, or is there. */
export function canToggleFirstPerson(): boolean {
  return isControlling() ? !hgrpFreeCamera() : subjectHGRPCharacter()?.entity !== undefined;
}

/**
 * Moves the camera to the character's eyes, or back: behind the one under control, to the orbit
 * view it left outside control mode.
 */
export function toggleFirstPerson(): void {
  if (!connectedWorld) return;
  if (isControlling()) {
    setHGRPFirstPerson(connectedWorld, !hgrpFirstPerson(connectedWorld));
  } else if (!leaveHGRPPreviewEyes(connectedWorld)) {
    const subject = subjectHGRPCharacter();
    if (subject) enterHGRPPreviewEyes(connectedWorld, subject);
  }
}

/** Whether the camera sees from a character's eyes, as the picture stands. */
export const firstPersonView = frameSampleStore(isFirstPerson);

// A view asked of the orbit camera takes it back from the eyes
function orbitViews() {
  if (connectedWorld) leaveHGRPPreviewEyes(connectedWorld);
  return cameraViews();
}

/** Whether the squad's keys hand control: under the follow camera, not a freed one. */
export function isLeadingSquad(): boolean {
  return isControlling() && !hgrpFreeCamera();
}

/** Hands control to the squad's `index`th member, as numbered on the squad bar. */
export function switchControl(index: number): void {
  if (connectedWorld) switchHGRPControl(connectedWorld, index);
}

export function setPlaybackPlaying(playing: boolean, target?: HGRPStageCharacter): void {
  const character = target ?? subjectHGRPCharacter();
  if (character) setHGRPPlaying(character, playing);
  refreshStage();
}

export function setPlaybackLoop(loop: boolean, target?: HGRPStageCharacter): void {
  const character = target ?? subjectHGRPCharacter();
  if (!character) return;
  releaseControlOf(character);
  pickHGRPPlayingClip(character, loop);
  refreshStage();
}

export function setPlaybackSpeed(speed: number, target?: HGRPStageCharacter): void {
  const playback = playbackOf(target ?? subjectHGRPCharacter());
  if (playback) playback.speed = speed;
  refreshStage();
}

export function seekPlayback(time: number, target?: HGRPStageCharacter): void {
  playbackOf(target ?? subjectHGRPCharacter())?.graph?.seek(time);
}

export function selectLookPreset(id: string): void {
  if (applyLookPreset(id)) {
    patch({ activeLookId: id });
  }
}

/** Shows a set (or none), under the look it opens with when it names one. */
export function selectScenery(world: World, id: HGRPSceneryId | 'none'): Promise<void> {
  const scenery = HGRP_SCENERY.find((entry) => entry.id === id);
  if (scenery && 'look' in scenery) selectLookPreset(scenery.look);
  return selectHGRPScenery(world, id);
}

/** The stage's air as cells that carry momentum (AIR_PARAMS). */
export function stageAir(): AirSettings {
  return hgrpAir();
}

export function setStageAir<K extends keyof AirSettings>(name: K, value: AirSettings[K]): void {
  if (connectedWorld) void setHGRPAir(connectedWorld, name, value);
}

/** Lays a cloud at the controlled character (the camera's target without one). */
export async function addCloud(settings: CloudSettings): Promise<void> {
  if (connectedWorld) await addHGRPCloud(connectedWorld, settings);
}

/** Takes every cloud away. */
export function removeClouds(): void {
  if (connectedWorld) removeHGRPClouds(connectedWorld);
}

/** What of the air the strikes stir is drawn (AIR_WAVE_PARAMS). */
export function stageAirWaves(): AirWaveSettings {
  return connectedWorld ? hgrpAirWaves(connectedWorld) : paramDefaults(AIR_WAVE_PARAMS);
}

export function setStageAirWaves<K extends keyof AirWaveSettings>(
  name: K,
  value: AirWaveSettings[K],
): void {
  if (connectedWorld) setHGRPAirWaves(connectedWorld, name, value);
}

/** The enemies about, those of them loading or away, and how many were broken. */
export const enemies = hgrpEnemies;
export const onEnemiesChange = onHGRPEnemiesChange;
export const readEnemies = readHGRPEnemies;

/** The models an enemy can take, and the one it takes unless another is chosen. */
export function enemyModels(): { models: HGRPEnemyModel[]; first: string | undefined } {
  return {
    models: hgrpEnemyModels(),
    first: hgrpDefaultEnemy(),
  };
}

/** Puts an enemy ahead of the view, the simulated physics on. */
export function addEnemy(model: string, settings: EnemySettings): void {
  if (connectedWorld) void addHGRPEnemy(connectedWorld, model, settings);
}

export function removeEnemies(): void {
  if (connectedWorld) removeHGRPEnemies(connectedWorld);
}

/** The cubes' settings (CUBE_PARAMS) and how many are out. */
export function cubes(): (CubeSettings & { count: number; capacity: number }) | undefined {
  return connectedWorld ? hgrpCubes(connectedWorld) : undefined;
}

export function setCube<K extends keyof CubeSettings>(name: K, value: CubeSettings[K]): void {
  if (connectedWorld) setHGRPCube(connectedWorld, name, value);
}

/** Drops cubes over the controlled character (the camera's target without one). */
export function addCubes(count: number): void {
  if (connectedWorld) addHGRPCubes(connectedWorld, count);
}

/** How many leaves of the heaps dropped by hand are out, of how many they can hold. */
export function leafPiles(): { count: number; capacity: number } | undefined {
  return connectedWorld ? hgrpLeafPiles(connectedWorld) : undefined;
}

/** Lets a heap of `count` leaves down at the controlled character (the camera's target without one). */
export function addLeafPile(count: number): void {
  if (connectedWorld) addHGRPLeafPile(connectedWorld, count);
}

/** Lights a fire on the ground at the controlled character (the camera's target without one). */
export function lightFire(settings: FireSettings): void {
  if (connectedWorld) lightHGRPFire(connectedWorld, settings);
}

/** Takes every leaf of the heaps dropped by hand away. */
export function removeLeafPiles(): void {
  if (connectedWorld) removeHGRPLeafPiles(connectedWorld);
}

/** Takes cubes away at random: `count` of them, or every one. */
export function removeCubes(count?: number): void {
  if (connectedWorld) removeHGRPCubes(connectedWorld, count);
}

/** Whether the strikes' volumes are left drawn, and for how long. */
export function strikeView(): StrikeViewSettings {
  return connectedWorld ? hgrpStrikeView(connectedWorld) : paramDefaults(STRIKE_VIEW_PARAMS);
}

export function setStrikeView<K extends keyof StrikeViewSettings>(
  name: K,
  value: StrikeViewSettings[K],
): void {
  if (connectedWorld) setHGRPStrikeView(connectedWorld, name, value);
}

/** How many attractors are laid. */
export function attractorCount(): number {
  return connectedWorld ? hgrpAttractorCount(connectedWorld) : 0;
}

/** Lays an attractor ahead of what the middle of the screen looks at. */
export function addAttractor(settings: AttractorSettings): void {
  if (connectedWorld) addHGRPAttractor(connectedWorld, settings);
}

/** Takes the newest attractor away, or every one. */
export function removeAttractors(all?: boolean): void {
  if (connectedWorld) removeHGRPAttractors(connectedWorld, all);
}

/** How many cube launchers are laid. */
export function launchers(): number {
  return connectedWorld ? hgrpLaunchers(connectedWorld) : 0;
}

/** Lays a cube launcher ahead of what the middle of the screen looks at. */
export function addLauncher(settings: LauncherSettings): void {
  if (connectedWorld) addHGRPLauncher(connectedWorld, settings);
}

/** Takes the newest cube launcher away, or every one. */
export function removeLaunchers(all?: boolean): void {
  if (connectedWorld) removeHGRPLaunchers(connectedWorld, all);
}

/** Which of the force fields' debug views are drawn (FIELD_VIEW_PARAMS). */
export function fieldViews(): FieldViewSettings {
  return connectedWorld ? hgrpFieldViews(connectedWorld) : paramDefaults(FIELD_VIEW_PARAMS);
}

export function setFieldView(view: keyof FieldViewSettings, shown: boolean): void {
  if (connectedWorld) setHGRPFieldView(connectedWorld, view, shown);
}

/** The scene's weather: what falls through the air with it (leaves) is the physics tab's. */
export function stageWeather(): WeatherComponent | undefined {
  return connectedWorld ? hgrpWeather(connectedWorld) : undefined;
}

/** The leaf fall's settings (LEAF_FALL_PARAMS), as its entity holds them. */
export function leafFall(): LeafFallSettings | undefined {
  return connectedWorld ? hgrpLeafFall(connectedWorld) : undefined;
}

export function setLeafFall<K extends keyof LeafFallSettings>(
  name: K,
  value: LeafFallSettings[K],
): void {
  if (connectedWorld) setHGRPLeafFall(connectedWorld, name, value);
}

export function leafFallStats(): LeafFallStats | undefined {
  return connectedWorld ? hgrpLeafFallStats(connectedWorld) : undefined;
}

/** The falling leaves' look, edited in place (the renderer reads it every frame). */
export function leafLook(): Partial<ProceduralParams<'leaf'>> | undefined {
  return connectedWorld ? hgrpLeafLookParams(connectedWorld) : undefined;
}

export function saveCurrentLook(label: string): void {
  const saved = saveLookPreset(label);
  patch({ looks: lookPresets(), activeLookId: saved.id });
}

export function deleteSavedLook(id: string): void {
  const preset = lookPresets().find((entry) => entry.id === id);
  if (!preset || preset.builtin) return;
  removeLookPreset(id);
  applyLookPreset('studio');
  patch({ looks: lookPresets(), activeLookId: 'studio' });
}

export function exportCurrentLook(): void {
  const { activeLookId } = workbench.getState();
  const preset = lookPresets().find((entry) => entry.id === activeLookId);
  exportLook(preset?.label.en ?? 'look');
}

export function importLookFile(): void {
  importLook(() => {
    const all = lookPresets();
    const last = all[all.length - 1];
    patch({ looks: all, ...(last && { activeLookId: last.id }) });
  });
}

export function applyCameraView(id: string): void {
  orbitViews().preset(id);
}

export function frameCameraSubject(): void {
  orbitViews().focus();
}

export function faceCameraSubject(): void {
  orbitViews().face();
}

export function resetCameraView(): void {
  orbitViews().reset();
}

export function setCameraLocked(locked: boolean): void {
  cameraViews().setLocked(locked);
}

export function hideWorkbenchUI(): void {
  setUIHidden(true);
}

export type ScreenshotOutcome = 'saved' | 'shared' | 'cancelled' | 'failed';

/**
 * Saves the scene canvas as a PNG. `share` hands it to the system share sheet where there is
 * one for files (a phone, where a download lands nowhere the user looks), else downloads it.
 */
export function captureScreenshot({
  share = false,
}: { share?: boolean } = {}): Promise<ScreenshotOutcome> {
  const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-scene-surface]');
  if (!canvas) {
    console.warn('[hgrp-ui] no scene canvas to capture');
    return Promise.resolve('failed');
  }
  const snap = workbench.getState();
  const subject = snap.subjectLabel || 'stage';
  const clip = snap.playback.clip.replace(/[\\/]/g, '_') || 'bind-pose';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const name = `hgrp-${subject}-${clip}-${stamp}.png`;
  return new Promise((resolve) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        console.warn('[hgrp-ui] the canvas gave no image');
        resolve('failed');
        return;
      }
      const file = new File([blob], name, { type: 'image/png' });
      if (share && navigator.canShare?.({ files: [file] })) {
        // Refused once the press is too long ago for the browser to count it a gesture: then the
        // image is downloaded instead. A share the user cancels is an AbortError and ends there.
        navigator.share({ files: [file] }).then(
          () => resolve('shared'),
          (error: unknown) => {
            if (error instanceof DOMException && error.name === 'AbortError') {
              resolve('cancelled');
              return;
            }
            downloadBlob(blob, name);
            resolve('saved');
          },
        );
        return;
      }
      downloadBlob(blob, name);
      resolve('saved');
    }, 'image/png');
  });
}

function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}

// ---- Stage & Post settings helpers ----

export function setStageGlobalScale(scale: number): void {
  setHGRPStageScale(scale);
  applyAllHGRPPlacements();
  refreshStage();
}

export function getStageDebugOptions() {
  return {
    slots: HGRP_DEBUG_SLOTS,
    channels: HGRP_DEBUG_CHANNELS,
    terms: HGRP_DEBUG_TERMS,
    views: DEBUG_VIEW_MODES,
    sceneSettings,
    sceneEnvironment,
    hgrpEnvironment,
    hdris: HGRP_HDRIS,
    selectHGRPEnvironment,
    setHGRPSky,
    bloomSettings,
    tonemapSettings,
    hgrpRenderSettings,
    // The lights the rig would feed the shading now, under its current switches
    activeSceneLightCount: () =>
      Math.min(
        countHGRPLights(
          hgrpRenderSettings.lights,
          connectedWorld ? extractLights(connectedWorld) : [],
        ),
        SCENE_LIGHT_CAPACITY,
      ),
    hgrpLightRig,
    loadedLightCount: hgrpLoadedLightCount,
    lightPages: HGRP_LIGHT_PAGES,
    setHGRPLightPage,
    floorSettings,
    applyFloorSettings,
    requestFrameHold,
    weather: () => (connectedWorld ? hgrpWeather(connectedWorld) : undefined),
    wind: () => (connectedWorld ? hgrpWind(connectedWorld) : undefined),
  };
}

// ---- Per-character material calibration helpers ----

export function collectHGRPMaterials(assetId: string): HGRPMaterialDescriptor[] {
  const model = assetRegistry.getAssetDescriptor<'gltf'>(assetId)?.rawData as GLTFModel | undefined;
  return model ? hgrpMaterialsOf(model) : [];
}

function countMaterialEdit(): void {
  patch({ materialEdits: workbench.getState().materialEdits + 1 });
}

export function ensureCharacterBaseline(
  character: HGRPStageCharacter,
  materials: HGRPMaterialDescriptor[],
): HGRPShadingState {
  const cached = presetBaselines.get(character.assetId);
  if (cached) return cached;
  const pristine = snapshotHGRPShading(materials);
  presetBaselines.set(character.assetId, pristine);
  try {
    const stored = localStorage.getItem(`hgrp-shading-${character.assetId}`);
    if (stored) {
      applyHGRPShading(materials, JSON.parse(stored) as HGRPShadingState);
    }
  } catch (error) {
    console.warn('[hgrp-ui] Ignoring unreadable localStorage state:', error);
  }
  return pristine;
}

export function hasMaterialOverrides(
  pristine: HGRPShadingState,
  materials: HGRPMaterialDescriptor[],
): boolean {
  return hgrpShadingDiffers(pristine, snapshotHGRPShading(materials));
}

export function saveCharacterOverrides(
  character: HGRPStageCharacter,
  materials: HGRPMaterialDescriptor[],
): void {
  try {
    localStorage.setItem(
      `hgrp-shading-${character.assetId}`,
      JSON.stringify(snapshotHGRPShading(materials)),
    );
  } catch (error) {
    console.warn('[hgrp-ui] Failed to persist overrides:', error);
  }
  countMaterialEdit();
}

export function resetCharacterOverrides(
  character: HGRPStageCharacter,
  materials: HGRPMaterialDescriptor[],
  pristine: HGRPShadingState,
): void {
  try {
    localStorage.removeItem(`hgrp-shading-${character.assetId}`);
  } catch {
    // ignore storage errors
  }
  applyHGRPShading(materials, pristine);
  countMaterialEdit();
}

export function exportCharacterOverrides(
  character: HGRPStageCharacter,
  materials: HGRPMaterialDescriptor[],
): void {
  const state = snapshotHGRPShading(materials);
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${character.assetId}-shading.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function importCharacterOverrides(
  materials: HGRPMaterialDescriptor[],
  onApplied: () => void,
): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json';
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as HGRPShadingState;
      applyHGRPShading(materials, parsed);
      onApplied();
      countMaterialEdit();
    } catch (error) {
      console.error('[hgrp-ui] Failed to import shading state:', error);
    }
  };
  input.click();
}

export function getActiveCameraComponents():
  | {
      entity: Entity;
      control: CameraControlComponent;
      camera: Camera3DComponent;
      transform: Transform3DComponent;
    }
  | undefined {
  if (!connectedWorld) return undefined;
  const entity = connectedWorld.getEntitiesWithComponents([ActiveCameraTag])[0] as
    | Entity
    | undefined;
  if (!entity) return undefined;
  const control = entity.getComponent<CameraControlComponent>(CameraControlComponent.componentName);
  const camera = entity.getComponent<Camera3DComponent>(Camera3DComponent.componentName);
  const transform = entity.getComponent<Transform3DComponent>(Transform3DComponent.componentName);
  if (!control || !camera || !transform) return undefined;
  return { entity, control, camera, transform };
}

export {
  applyHGRPPlacement,
  hgrpMaterialTunables,
  hgrpRefreshPermutation,
  hgrpStage,
  resetHGRPPlacement,
  setHGRPWeaponVisible,
};
