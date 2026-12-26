import type { HGRPCharacter } from '@hgrp/prefabs/character';
import { isHGRPOwnOutfit } from '@hgrp/prefabs/dress';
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
import { endClipOver } from '@ecs/entities/clipPlayback';
import { AnimGraphComponent } from '@ecs/components/rendering/AnimGraphComponent';
import { MeshRenderComponent } from '@ecs/components/rendering/render/MeshRenderComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import { World } from '@ecs/core/ecs/World';
import { PROP_RATES, type PropRate } from '@ecs/systems/physics/props/protocol';
import { PropWorldSystem } from '@ecs/systems/physics/props/main/PropWorldSystem';
import { isMobileDevice } from '@ecs/utils/platform';
import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { extractLights } from '@ecs/systems/rendering/lightExtraction';
import { AnimationClip } from '@animation/clip/types';
import { createStore } from 'zustand/vanilla';
import {
  downloadJson,
  forgetStored,
  openJson,
  readStored,
  writeStored,
} from '../workbench/overrides';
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
import { gradingSettings } from '@renderer/webGPU/renderer/passes/grading';
import { sceneEnvironment } from '@renderer/webGPU/renderer/sceneEnvironment';
import {
  HGRP_HDRIS,
  hgrpEnvironment,
  selectHGRPEnvironment,
  setHGRPSky,
} from '../../stages/hgrp/environment';
import { setHGRPEffects } from '../../stages/hgrp/effects';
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
import {
  type HGRPSceneryId,
  lookOfHGRPScenery,
  selectHGRPScenery,
} from '../../stages/hgrp/scenery';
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
  hgrpRigLights,
  hgrpLoadedLightCount,
  resetHGRPRigLights,
  setHGRPLightPage,
  setHGRPRigLight,
} from '../../stages/hgrp/lightPage';
import {
  applyLookPreset,
  applyLookPresetSection,
  exportLook,
  HGRPLookPreset,
  type HGRPLookSection,
  importLook,
  lookPresets,
  defaultLookId,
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
  playHGRPClipOver,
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
import { hgrpCutscenes } from '../../stages/hgrp/cutscene';
import {
  isHGRPWardrobePending,
  leaveHGRPWardrobe,
  setHGRPBodyPart,
  wearHGRPItems,
} from '../../stages/hgrp/wardrobe';
import type { Outfit } from '@ecs/wardrobe/outfit';
import { cameraViews } from '../camera/views';
import type { Text } from '../i18n/text';
import { frameSampleStore } from './frameSample';
import { captureScene, type ScreenshotOutcome } from '../workbench/screenshot';
import {
  connectWorkbenchWorld,
  getActiveCameraComponents,
  workbenchWorld,
} from '../workbench/world';
import { motionFileId } from './motionFile';
import {
  hgrpBodyPart,
  type HGRPSharedBody,
  readHGRPSharedBodies,
} from '../../stages/hgrp/sharedBodies';
import { keepEqual } from './keepEqual';
import { connectPreferences, preferences } from './preferences';
import { isUIHidden, onUIHiddenChange } from '../visibility';

// In the order the inspector shows them
export const INSPECTOR_TABS = [
  'stage',
  'scene',
  'character',
  'camera',
  'physics',
  'mmd',
  'export',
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
  // One of the wardrobe's base bodies (HGRPStageCharacter.baseBody)
  baseBody: boolean;
  onStage: boolean;
  loading: boolean;
  focused: boolean;
  hasWeapons: boolean;
  weaponVisible: boolean;
  // What it wears from its wardrobe, and whether a change of it is still loading
  outfit: Outfit | undefined;
  dressing: boolean;
  // Whether it is dressed from the wardrobe at all, not drawn as the set has it
  dressed: boolean;
  // Whether its bone cloth runs where the user has not said
  clothByDefault: boolean;
}

/** The base body every character of a build shares. */
export interface WorkbenchBody {
  id: string;
  slots: {
    slot: string;
    // The item that stands in for this piece of it; '' for the body's own
    part: string;
    items: { id: string; source: string }[];
  }[];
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

/** What there is to put on the stage: its characters, or a cutscene that takes it whole. */
export type RosterTabId = 'characters' | 'cutscenes';

export interface WorkbenchLayoutState {
  topBarOpen: boolean;
  rosterOpen: boolean;
  // What the left panel lists
  rosterTab: RosterTabId;
  // The groups of cutscenes folded away
  foldedCutscenes: readonly string[];
  // Story cutscenes load the level they are set in
  cutsceneLevels: boolean;
  transportOpen: boolean;
  inspectorOpen: boolean;
  inspectorTab: InspectorTabId;
  fpsVisible: boolean;
  // Ticks a simulated second the loose props are stepped at
  physicsRate: PropRate;
  // Whether the bone cloth simulates under a character's own clips, and under clips borrowed from
  // another character, as the user set it; unset, while a character is drawn in parts, phones aside
  // (applyHGRPPartsCloth)
  ownClipsCloth: boolean | undefined;
  borrowedClipsCloth: boolean | undefined;
  stateMachineOpen: boolean;
  // The set the page opens on, as the user chose it; unset, the stage's own
  openingScenery: HGRPSceneryId | 'none' | undefined;
}

const LAYOUT_STORAGE_KEY = 'hgrp-workbench-layout-v2';

function layoutDefaults(): WorkbenchLayoutState {
  return {
    topBarOpen: true,
    rosterOpen: true,
    rosterTab: 'characters',
    foldedCutscenes: [],
    cutsceneLevels: true,
    transportOpen: true,
    inspectorOpen: false,
    inspectorTab: 'stage',
    // Timing the GPU's passes reads a buffer back every frame: a phone does it only when asked
    fpsVisible: !isMobileDevice(),
    physicsRate: 30,
    ownClipsCloth: undefined,
    borrowedClipsCloth: undefined,
    stateMachineOpen: true,
    openingScenery: undefined,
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
      rosterTab: parsed.rosterTab === 'cutscenes' ? 'cutscenes' : defaults.rosterTab,
      foldedCutscenes: Array.isArray(parsed.foldedCutscenes)
        ? parsed.foldedCutscenes
        : defaults.foldedCutscenes,
      cutsceneLevels:
        typeof parsed.cutsceneLevels === 'boolean'
          ? parsed.cutsceneLevels
          : defaults.cutsceneLevels,
      transportOpen:
        typeof parsed.transportOpen === 'boolean' ? parsed.transportOpen : defaults.transportOpen,
      inspectorOpen:
        typeof parsed.inspectorOpen === 'boolean' ? parsed.inspectorOpen : defaults.inspectorOpen,
      inspectorTab: isInspectorTab(parsed.inspectorTab)
        ? parsed.inspectorTab
        : defaults.inspectorTab,
      fpsVisible: typeof parsed.fpsVisible === 'boolean' ? parsed.fpsVisible : defaults.fpsVisible,
      physicsRate: PROP_RATES.includes(parsed.physicsRate as PropRate)
        ? (parsed.physicsRate as PropRate)
        : defaults.physicsRate,
      ownClipsCloth:
        typeof parsed.ownClipsCloth === 'boolean' ? parsed.ownClipsCloth : defaults.ownClipsCloth,
      borrowedClipsCloth:
        typeof parsed.borrowedClipsCloth === 'boolean'
          ? parsed.borrowedClipsCloth
          : defaults.borrowedClipsCloth,
      stateMachineOpen:
        typeof parsed.stateMachineOpen === 'boolean'
          ? parsed.stateMachineOpen
          : defaults.stateMachineOpen,
      // Whether there is such a set is known once the asset set is open (openingHGRPScenery)
      openingScenery:
        typeof parsed.openingScenery === 'string' ? parsed.openingScenery : defaults.openingScenery,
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
  // Undefined until the settings have read them
  bodies: WorkbenchBody[] | undefined;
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
  // Control mode's clip picker, and whether what it picks loops
  clipPickerOpen: boolean;
  clipLoops: boolean;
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

const presetBaselines = new WeakMap<GLTFModel, HGRPShadingState>();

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
  bodies: undefined,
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
  clipPickerOpen: false,
  clipLoops: false,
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
    timeStopped: workbenchWorld?.isTimeStopped() ?? false,
    freeCamera: hgrpFreeCamera(),
    timeScale: workbenchWorld?.getTimeScale() ?? 1,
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
  | 'characters'
  | 'bodies'
  | 'subjectId'
  | 'subjectLabel'
  | 'subjectName'
  | 'clips'
  | 'playback'
  | 'control'
>;

// The base bodies of the asset set, once the settings have asked for them
let sharedBodies: HGRPSharedBody[] | undefined;

const readBodies = (): WorkbenchBody[] | undefined =>
  sharedBodies?.map((body) => ({
    id: body.id,
    slots: body.slots.map((of) => ({
      slot: of.slot,
      part: hgrpBodyPart(body, of),
      items: of.items,
    })),
  }));

export async function loadSharedBodies(): Promise<void> {
  if (sharedBodies) return;
  try {
    sharedBodies = await readHGRPSharedBodies();
    patch({ bodies: readBodies() });
  } catch (error) {
    console.warn('[hgrp] the base bodies cannot be read:', error);
  }
}

function readStage(): StageProjection {
  const focused = focusedHGRPCharacter();
  const subject = subjectHGRPCharacter();
  // Under control the clips are picked for whoever the keys move
  const player = hgrpControlled()?.character ?? subject;
  return {
    characters: hgrpStage.characters.map((character) => ({
      assetId: character.assetId,
      label: character.label,
      name: hgrpCharacterName(character),
      portrait: character.identity?.portrait,
      baseBody: character.baseBody,
      onStage: hgrpOnStage(character),
      loading: isHGRPCharacterLoading(character),
      focused: character === focused,
      hasWeapons: character.weapon !== undefined,
      weaponVisible: character.weaponVisible,
      outfit: character.wardrobe?.outfit,
      dressing: isHGRPWardrobePending(character),
      dressed: isHGRPDressed(character),
      clothByDefault: character.clothByDefault,
    })),
    bodies: readBodies(),
    subjectId: subject?.assetId,
    subjectLabel: subject?.label ?? '',
    subjectName: subject && hgrpCharacterName(subject),
    clips: player
      ? player.source.clips.map((clip) => ({
          name: clip.name,
          folder: clipFolderLabel(clip),
          duration: clip.duration,
          own: clip.own,
          drivesBody: clip.drivesBody,
          humanoid: clip.humanoid,
          bodyStill: clip.humanoid && !hasHGRPAvatar(player),
          browse: clip.browse,
        }))
      : [],
    playback: readPlayback(),
    control: readControl(subject),
  };
}

// Re-reads what the stage modules own; called after anything that changed it
function refreshStage(): void {
  if (workbenchWorld && !hgrpControlled()) {
    followHGRPPreviewEyes(workbenchWorld, subjectHGRPCharacter());
  }
  patch(readStage());
}

function refreshLooks(): void {
  patch({ looks: lookPresets() });
}

export function connectHGRPWorkbench(world: World): () => void {
  const disconnectWorld = connectWorkbenchWorld(world);
  connectPreferences(getActiveCameraComponents);
  setHGRPEffects(world, preferences.getState().display.effects);
  const layout = readLayoutMemory();
  const props = propWorldOf(world);
  if (props) props.rate = layout.physicsRate;
  // The roster is read once the asset set is open, before or after this
  hgrpStage.clipCloth = { own: layout.ownClipsCloth, borrowed: layout.borrowedClipsCloth };
  for (const character of hgrpStage.characters) {
    character.ownClipCloth = layout.ownClipsCloth;
    character.borrowedClipCloth = layout.borrowedClipsCloth;
  }
  patch({
    ...readStage(),
    looks: lookPresets(),
    activeLookId: defaultLookId(),
    cameraLocked: cameraViews().isLocked(),
    hidden: isUIHidden(),
    layout,
    aboutOpen: !noticeAcknowledged(),
    controlLoad: hgrpControlLoading(),
  });

  const unsubs = [
    preferences.subscribe(({ display }) => setHGRPEffects(world, display.effects)),
    onHGRPStageChange(refreshStage),
    onHGRPFocusChange(refreshStage),
    onHGRPControlChange(() => {
      const entered = !workbench.getState().control.controlled;
      refreshStage();
      // Control mode plays in the whole view: entering it, by any path, puts the inspector away
      if (entered && workbench.getState().control.controlled) setInspectorOpen(false);
      if (!workbench.getState().control.controlled) patch({ clipPickerOpen: false });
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
    disconnectWorld();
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

/** Opens the left panel on `tab`. */
export function openRoster(tab: RosterTabId): void {
  setLayout({ rosterOpen: true, rosterTab: tab });
}

export function setRosterTab(tab: RosterTabId): void {
  setLayout({ rosterTab: tab });
}

export function toggleCutsceneGroup(id: string): void {
  const { foldedCutscenes: folded } = workbench.getState().layout;
  setLayout({
    foldedCutscenes: folded.includes(id) ? folded.filter((each) => each !== id) : [...folded, id],
  });
}

export function setCutsceneLevels(load: boolean): void {
  setLayout({ cutsceneLevels: load });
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

function propWorldOf(world: World | undefined): PropWorldSystem | undefined {
  return (
    world?.getSystem<PropWorldSystem>(PropWorldSystem.systemName, SystemPriorities.RENDER) ??
    undefined
  );
}

export function setOwnClipCloth(on: boolean | undefined): void {
  hgrpStage.clipCloth.own = on;
  for (const character of hgrpStage.characters) {
    character.ownClipCloth = on;
    applyHGRPClipCloth(character);
  }
  setLayout({ ownClipsCloth: on });
}

export function setBorrowedClipCloth(on: boolean | undefined): void {
  hgrpStage.clipCloth.borrowed = on;
  for (const character of hgrpStage.characters) {
    character.borrowedClipCloth = on;
    applyHGRPClipCloth(character);
  }
  setLayout({ borrowedClipsCloth: on });
}

export function setPhysicsRate(rate: PropRate): void {
  const props = propWorldOf(workbenchWorld);
  if (props) props.rate = rate;
  setLayout({ physicsRate: rate });
}

/** Puts the rendering's share of the settings back to their defaults. */
export function resetDisplayLayout(): void {
  const defaults = layoutDefaults();
  setPhysicsRate(defaults.physicsRate);
  setFpsVisible(defaults.fpsVisible);
  setCutsceneLevels(defaults.cutsceneLevels);
}

/** Chooses the set the page opens on from the next visit; undefined goes back to the stage's own. */
export function setOpeningScenery(id: HGRPSceneryId | 'none' | undefined): void {
  setLayout({ openingScenery: id });
}

export function resetClipCloth(): void {
  const defaults = layoutDefaults();
  setOwnClipCloth(defaults.ownClipsCloth);
  setBorrowedClipCloth(defaults.borrowedClipsCloth);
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
  if (!workbenchWorld) return false;
  try {
    await setHGRPCharacterVisible(workbenchWorld, character, true);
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
  if (!character || !workbenchWorld) return;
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
  await setHGRPCharacterVisible(workbenchWorld, character, false);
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
  if (!workbenchWorld) return;
  try {
    await setHGRPWeapon(workbenchWorld, character, weaponId);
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
  if (!workbenchWorld) return;
  try {
    await setHGRPWeaponRefined(workbenchWorld, character, refined);
  } catch (error) {
    console.warn(`[hgrp] ${character.label}: weapon refinement not switched`, error);
  }
  refreshStage();
}

// Wears wardrobe items on the character, by slot ('' empties a slot)
export async function wearCharacterItems(
  character: HGRPStageCharacter,
  change: Readonly<Record<string, string>>,
  onChange: () => void,
): Promise<void> {
  if (!workbenchWorld) return;
  try {
    await wearHGRPItems(workbenchWorld, character, change, onChange);
  } catch (error) {
    console.warn(`[hgrp] ${character.label}: clothes not changed`, error);
  }
}

// Wears the character's own clothes again, and whatever else it has of its own
export function wearCharacterOwn(
  character: HGRPStageCharacter,
  onChange: () => void,
): Promise<void> {
  const { outfit = {}, own = {} } = character.wardrobe ?? {};
  return wearCharacterItems(character, { ...emptied(outfit), ...own }, onChange);
}

const emptied = (outfit: Outfit) =>
  Object.fromEntries(Object.keys(outfit).map((slot) => [slot, '']));

// What a character wore of its wardrobe when it was last drawn as its complete model again
const wornBefore = new WeakMap<HGRPStageCharacter, Outfit>();

// Draws the character in parts, its head on the base body and what that wears, or as its
// complete model with nothing of its wardrobe on stage
export async function setCharacterInParts(
  character: HGRPStageCharacter,
  on: boolean,
  onChange: () => void,
): Promise<void> {
  const { wardrobe } = character;
  if (!wardrobe || on === isHGRPDressed(character)) return;
  if (!on) {
    wornBefore.set(character, wardrobe.outfit);
    leaveHGRPWardrobe(character, onChange);
    return;
  }
  const before = wornBefore.get(character);
  await wearCharacterItems(
    character,
    before ? { ...emptied(wardrobe.own), ...before } : {},
    onChange,
  );
}

// Whether the character is drawn in parts: a change of clothes makes an outfit of its own, leaving
// the wardrobe puts the character's back
export function isHGRPDressed({ wardrobe }: HGRPStageCharacter): boolean {
  return wardrobe !== undefined && wardrobe.outfit !== wardrobe.own;
}

// Makes `item` ('' for the body's own) the part a shared body has in `slot`, on everyone who is
// dressed on it
export async function selectBodyPart(bodyId: string, slot: string, item: string): Promise<void> {
  if (!workbenchWorld) return;
  try {
    const drawn = setHGRPBodyPart(workbenchWorld, bodyId, slot, item, refreshStage);
    // The choice itself is made at once, also where nobody is dressed on the body
    refreshStage();
    await drawn;
  } catch (error) {
    console.warn(`[hgrp] ${bodyId}: ${slot} not changed`, error);
  }
}

// Unlock or lock the character's max potential (its CharacterNPR_VFX layer and potential effects)
export async function setCharacterMaxPotential(
  character: HGRPStageCharacter,
  on: boolean,
): Promise<void> {
  if (!workbenchWorld) return;
  await setHGRPMaxPotential(workbenchWorld, character, on);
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
    if (workbenchWorld) {
      previewHGRPSkills(workbenchWorld, character, name).catch((error: unknown) => {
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
  const motion = await attachHGRPMmdMotion(subject, buffer, await motionFileId(buffer), settings);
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
  if (workbenchWorld) releaseHGRPCharacter(workbenchWorld, character);
}

/**
 * Puts the subject under the player's control, moving with its body type's locomotion set;
 * `bodyType` for a subject without battle data.
 */
export async function enterControl(bodyType?: string): Promise<void> {
  const subject = subjectHGRPCharacter();
  if (!subject || !workbenchWorld) return;
  try {
    await enterHGRPControl(workbenchWorld, subject, bodyType);
  } catch (error) {
    console.error(error);
  }
}

export function exitControl(): void {
  if (workbenchWorld) exitHGRPControl(workbenchWorld);
}

export function isControlling(): boolean {
  return hgrpControlled() !== undefined;
}

/** Stops or resumes time in control mode; the camera stays free. */
export function toggleTimeStop(): void {
  if (workbenchWorld) setHGRPTimeStopped(workbenchWorld, !workbenchWorld.isTimeStopped());
}

/** The time scales control mode offers, slowest first. */
export const TIME_SCALES = [0.1, 0.25, 0.5, 1, 1.5, 2] as const;

/** Sets how fast time runs in control mode. */
export function setTimeScale(scale: number): void {
  if (workbenchWorld) setHGRPTimeScale(workbenchWorld, scale);
}

/** Moves the time scale `steps` entries along TIME_SCALES, stopping at either end. */
export function stepTimeScale(steps: number): void {
  if (!workbenchWorld) return;
  const current = workbenchWorld.getTimeScale();
  const index = TIME_SCALES.findIndex((scale) => scale >= current);
  const from = index < 0 ? TIME_SCALES.length - 1 : index;
  const to = Math.min(TIME_SCALES.length - 1, Math.max(0, from + steps));
  setHGRPTimeScale(workbenchWorld, TIME_SCALES[to]);
}

export function isTimeStopped(): boolean {
  return isControlling() && (workbenchWorld?.isTimeStopped() ?? false);
}

/** While time is stopped, frees the camera from the character or gives it back. */
export function toggleFreeCamera(): void {
  if (workbenchWorld) setHGRPFreeCamera(workbenchWorld, !hgrpFreeCamera());
}

export function setClipPickerOpen(open: boolean): void {
  // The list is picked from with the cursor, which control mode has locked
  if (open) document.exitPointerLock();
  patch({ clipPickerOpen: open });
}

export function toggleClipPicker(): void {
  setClipPickerOpen(!workbench.getState().clipPickerOpen);
}

export function setClipLoops(loops: boolean): void {
  patch({ clipLoops: loops });
}

// The clip last asked for under control: one that loads slower than the next is not played
let wantedClip: string | undefined;

/** Plays a clip on the character under control, which the next thing asked of it ends. */
export async function playControlledClip(name: string): Promise<void> {
  const character = hgrpControlled()?.character;
  if (!workbenchWorld || !character) return;
  wantedClip = name;
  try {
    await Promise.all([
      ensureHGRPClip(hgrpContent(), character, name),
      previewHGRPSkills(workbenchWorld, character, name),
    ]);
  } catch (error) {
    console.error(error);
    return;
  }
  if (wantedClip !== name || hgrpControlled()?.character !== character) return;
  playHGRPClipOver(character, name, workbench.getState().clipLoops);
}

/** Ends the clip the character under control plays. */
export function stopControlledClip(): void {
  wantedClip = undefined;
  const entity = hgrpControlled()?.character.entity;
  if (entity) endClipOver(entity);
}

/** Whether the camera sees from the character's eyes. */
export function isFirstPerson(): boolean {
  return hgrpPreviewEyes() || (!!workbenchWorld && hgrpFirstPerson(workbenchWorld));
}

/** Whether the camera can go to a character's eyes, or is there. */
export function canToggleFirstPerson(): boolean {
  if (hgrpCutscenes.getState().shown) return false;
  return isControlling() ? !hgrpFreeCamera() : subjectHGRPCharacter()?.entity !== undefined;
}

/**
 * Moves the camera to the character's eyes, or back: behind the one under control, to the orbit
 * view it left outside control mode.
 */
export function toggleFirstPerson(): void {
  if (!workbenchWorld) return;
  if (isControlling()) {
    setHGRPFirstPerson(workbenchWorld, !hgrpFirstPerson(workbenchWorld));
  } else if (!leaveHGRPPreviewEyes(workbenchWorld)) {
    const subject = subjectHGRPCharacter();
    if (subject) enterHGRPPreviewEyes(workbenchWorld, subject);
  }
}

/** Whether the camera sees from a character's eyes, as the picture stands. */
export const firstPersonView = frameSampleStore(isFirstPerson);

// A view asked of the orbit camera takes it back from the eyes
function orbitViews() {
  if (workbenchWorld) leaveHGRPPreviewEyes(workbenchWorld);
  return cameraViews();
}

/** Whether the squad's keys hand control: under the follow camera, not a freed one. */
export function isLeadingSquad(): boolean {
  return isControlling() && !hgrpFreeCamera();
}

/** Hands control to the squad's `index`th member, as numbered on the squad bar. */
export function switchControl(index: number): void {
  if (workbenchWorld) switchHGRPControl(workbenchWorld, index);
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
  playbackOf(target ?? subjectHGRPCharacter())?.posing?.seek(time);
}

export function selectLookPreset(id: string): void {
  if (applyLookPreset(id)) {
    patch({ activeLookId: id });
  }
}

/** Shows the look an asset set opens with, among the looks it brings; called once it is open. */
export function openDefaultLook(): void {
  refreshLooks();
  selectLookPreset(defaultLookId());
}

/** Puts one section of the picture back to what the selected look holds for it. */
export function resetLookSection(section: HGRPLookSection): void {
  applyLookPresetSection(workbench.getState().activeLookId, section);
}

/** Shows a set (or none), under the look it opens with when it names one. */
export function selectScenery(
  world: World,
  id: HGRPSceneryId | 'none',
  variant?: string,
): Promise<void> {
  const look = lookOfHGRPScenery(id);
  if (look) selectLookPreset(look);
  return selectHGRPScenery(world, id, variant);
}

/** The stage's air as cells that carry momentum (AIR_PARAMS). */
export function stageAir(): AirSettings {
  return hgrpAir();
}

export function setStageAir<K extends keyof AirSettings>(name: K, value: AirSettings[K]): void {
  if (workbenchWorld) void setHGRPAir(workbenchWorld, name, value);
}

/** Lays a cloud at the controlled character (the camera's target without one). */
export async function addCloud(settings: CloudSettings): Promise<void> {
  if (workbenchWorld) await addHGRPCloud(workbenchWorld, settings);
}

/** Takes every cloud away. */
export function removeClouds(): void {
  if (workbenchWorld) removeHGRPClouds(workbenchWorld);
}

/** What of the air the strikes stir is drawn (AIR_WAVE_PARAMS). */
export function stageAirWaves(): AirWaveSettings {
  return workbenchWorld ? hgrpAirWaves(workbenchWorld) : paramDefaults(AIR_WAVE_PARAMS);
}

export function setStageAirWaves<K extends keyof AirWaveSettings>(
  name: K,
  value: AirWaveSettings[K],
): void {
  if (workbenchWorld) setHGRPAirWaves(workbenchWorld, name, value);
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
  if (workbenchWorld) void addHGRPEnemy(workbenchWorld, model, settings);
}

export function removeEnemies(): void {
  if (workbenchWorld) removeHGRPEnemies(workbenchWorld);
}

/** The cubes' settings (CUBE_PARAMS) and how many are out. */
export function cubes(): (CubeSettings & { count: number; capacity: number }) | undefined {
  return workbenchWorld ? hgrpCubes(workbenchWorld) : undefined;
}

export function setCube<K extends keyof CubeSettings>(name: K, value: CubeSettings[K]): void {
  if (workbenchWorld) setHGRPCube(workbenchWorld, name, value);
}

/** Drops cubes over the controlled character (the camera's target without one). */
export function addCubes(count: number): void {
  if (workbenchWorld) addHGRPCubes(workbenchWorld, count);
}

/** How many leaves of the heaps dropped by hand are out, of how many they can hold. */
export function leafPiles(): { count: number; capacity: number } | undefined {
  return workbenchWorld ? hgrpLeafPiles(workbenchWorld) : undefined;
}

/** Lets a heap of `count` leaves down at the controlled character (the camera's target without one). */
export function addLeafPile(count: number): void {
  if (workbenchWorld) addHGRPLeafPile(workbenchWorld, count);
}

/** Lights a fire on the ground at the controlled character (the camera's target without one). */
export function lightFire(settings: FireSettings): void {
  if (workbenchWorld) lightHGRPFire(workbenchWorld, settings);
}

/** Takes every leaf of the heaps dropped by hand away. */
export function removeLeafPiles(): void {
  if (workbenchWorld) removeHGRPLeafPiles(workbenchWorld);
}

/** Takes cubes away at random: `count` of them, or every one. */
export function removeCubes(count?: number): void {
  if (workbenchWorld) removeHGRPCubes(workbenchWorld, count);
}

/** Whether the strikes' volumes are left drawn, and for how long. */
export function strikeView(): StrikeViewSettings {
  return workbenchWorld ? hgrpStrikeView(workbenchWorld) : paramDefaults(STRIKE_VIEW_PARAMS);
}

export function setStrikeView<K extends keyof StrikeViewSettings>(
  name: K,
  value: StrikeViewSettings[K],
): void {
  if (workbenchWorld) setHGRPStrikeView(workbenchWorld, name, value);
}

/** How many attractors are laid. */
export function attractorCount(): number {
  return workbenchWorld ? hgrpAttractorCount(workbenchWorld) : 0;
}

/** Lays an attractor ahead of what the middle of the screen looks at. */
export function addAttractor(settings: AttractorSettings): void {
  if (workbenchWorld) addHGRPAttractor(workbenchWorld, settings);
}

/** Takes the newest attractor away, or every one. */
export function removeAttractors(all?: boolean): void {
  if (workbenchWorld) removeHGRPAttractors(workbenchWorld, all);
}

/** How many cube launchers are laid. */
export function launchers(): number {
  return workbenchWorld ? hgrpLaunchers(workbenchWorld) : 0;
}

/** Lays a cube launcher ahead of what the middle of the screen looks at. */
export function addLauncher(settings: LauncherSettings): void {
  if (workbenchWorld) addHGRPLauncher(workbenchWorld, settings);
}

/** Takes the newest cube launcher away, or every one. */
export function removeLaunchers(all?: boolean): void {
  if (workbenchWorld) removeHGRPLaunchers(workbenchWorld, all);
}

/** Which of the force fields' debug views are drawn (FIELD_VIEW_PARAMS). */
export function fieldViews(): FieldViewSettings {
  return workbenchWorld ? hgrpFieldViews(workbenchWorld) : paramDefaults(FIELD_VIEW_PARAMS);
}

export function setFieldView(view: keyof FieldViewSettings, shown: boolean): void {
  if (workbenchWorld) setHGRPFieldView(workbenchWorld, view, shown);
}

/** The scene's weather: what falls through the air with it (leaves) is the physics tab's. */
export function stageWeather(): WeatherComponent | undefined {
  return workbenchWorld ? hgrpWeather(workbenchWorld) : undefined;
}

/** The leaf fall's settings (LEAF_FALL_PARAMS), as its entity holds them. */
export function leafFall(): LeafFallSettings | undefined {
  return workbenchWorld ? hgrpLeafFall(workbenchWorld) : undefined;
}

export function setLeafFall<K extends keyof LeafFallSettings>(
  name: K,
  value: LeafFallSettings[K],
): void {
  if (workbenchWorld) setHGRPLeafFall(workbenchWorld, name, value);
}

export function leafFallStats(): LeafFallStats | undefined {
  return workbenchWorld ? hgrpLeafFallStats(workbenchWorld) : undefined;
}

/** The falling leaves' look, edited in place (the renderer reads it every frame). */
export function leafLook(): Partial<ProceduralParams<'leaf'>> | undefined {
  return workbenchWorld ? hgrpLeafLookParams(workbenchWorld) : undefined;
}

export function saveCurrentLook(label: string): void {
  const saved = saveLookPreset(label);
  patch({ looks: lookPresets(), activeLookId: saved.id });
}

export function deleteSavedLook(id: string): void {
  const preset = lookPresets().find((entry) => entry.id === id);
  if (!preset || preset.builtin) return;
  removeLookPreset(id);
  applyLookPreset(defaultLookId());
  patch({ looks: lookPresets(), activeLookId: defaultLookId() });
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

/**
 * Saves the scene canvas as a PNG. `share` hands it to the system share sheet where there is
 * one for files (a phone, where a download lands nowhere the user looks), else downloads it. `of`
 * names the picture; absent, the subject and its clip do.
 */
export function captureScreenshot({
  share = false,
  of,
}: { share?: boolean; of?: string } = {}): Promise<ScreenshotOutcome> {
  const snap = workbench.getState();
  const subject = snap.subjectLabel || 'stage';
  const clip = snap.playback.clip.replace(/[\\/]/g, '_') || 'bind-pose';
  return captureScene(`hgrp-${of ?? `${subject}-${clip}`}`, { share });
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
    gradingSettings,
    hgrpRenderSettings,
    // The lights the rig would feed the shading now, under its current switches
    activeSceneLightCount: () =>
      Math.min(
        countHGRPLights(
          hgrpRenderSettings.lights,
          workbenchWorld ? extractLights(workbenchWorld) : [],
        ),
        SCENE_LIGHT_CAPACITY,
      ),
    hgrpLightRig,
    loadedLightCount: hgrpLoadedLightCount,
    lightPages: HGRP_LIGHT_PAGES,
    setHGRPLightPage,
    // The lit group's lights of a character, for calibrating one light at a time
    rigLights: (character: HGRPCharacter) =>
      workbenchWorld ? hgrpRigLights(workbenchWorld, character) : undefined,
    setRigLight: (id: string, change: { enabled?: boolean; intensity?: number }) => {
      if (workbenchWorld) setHGRPRigLight(workbenchWorld, id, change);
    },
    resetRigLights: (character: HGRPCharacter) => {
      if (workbenchWorld) resetHGRPRigLights(workbenchWorld, character);
    },
    floorSettings,
    applyFloorSettings,
    requestFrameHold,
    weather: () => (workbenchWorld ? hgrpWeather(workbenchWorld) : undefined),
    wind: () => (workbenchWorld ? hgrpWind(workbenchWorld) : undefined),
  };
}

// ---- Per-character material calibration helpers ----

/** The materials of one model a character is drawn of: its own, or one of its wardrobe. */
export interface CharacterMaterials {
  assetId: string;
  // The wardrobe source it is, for one of those
  source?: string;
  materials: HGRPMaterialDescriptor[];
  // Those of them seen on the character
  shown: HGRPMaterialDescriptor[];
  pristine: HGRPShadingState;
}

/** A calibration file: the character's own materials, and by asset those of what it wears. */
interface CharacterShading extends HGRPShadingState {
  worn?: Record<string, HGRPShadingState>;
}

/**
 * The materials of the character by the model they are of, its own first. Dressed in parts it is
 * drawn of several models, and of its own only what is still seen (its head) is listed.
 */
export function characterMaterials(character: HGRPStageCharacter): CharacterMaterials[] {
  const { entity, wardrobe } = character;
  const inParts =
    wardrobe?.dressed !== undefined &&
    (wardrobe.self !== undefined ||
      (isHGRPDressed(character) && !isHGRPOwnOutfit(wardrobe, wardrobe.outfit)));
  const groups = [materialsOf(character.assetId, inParts ? entity : undefined)];
  if (inParts) {
    const { body, bodyId, models } = wardrobe;
    if (body) groups.push(materialsOf(body.assetId, body.entity, bodyId));
    for (const [id, model] of models) groups.push(materialsOf(model.assetId, model.entity, id));
  }
  return groups.filter((group) => group !== undefined);
}

// What is seen of the model is what `entity` draws of it; without one, all of it
function materialsOf(
  assetId: string,
  entity: Entity | undefined,
  source?: string,
): CharacterMaterials | undefined {
  const model = assetRegistry.getAssetDescriptor<'gltf'>(assetId)?.rawData as GLTFModel | undefined;
  if (!model) return undefined;
  const materials = hgrpMaterialsOf(model);
  const render = entity?.tryGetComponent(MeshRenderComponent);
  return {
    assetId,
    source,
    materials,
    // Without the skin drawn in its wearer's tone: that is made anew at every change of clothes
    shown: render
      ? hgrpMaterialsOf(
          model,
          (instance, material) =>
            render.isInstanceVisible(instance) && render.materialOf(material) === material,
        )
      : materials,
    pristine: ensureBaseline(assetId, model, materials),
  };
}

function countMaterialEdit(): void {
  patch({ materialEdits: workbench.getState().materialEdits + 1 });
}

// A model loaded again has its cooked values again: it meets the saved ones anew
function ensureBaseline(
  assetId: string,
  model: GLTFModel,
  materials: HGRPMaterialDescriptor[],
): HGRPShadingState {
  const cached = presetBaselines.get(model);
  if (cached) return cached;
  const pristine = snapshotHGRPShading(materials);
  presetBaselines.set(model, pristine);
  const stored = readStored<HGRPShadingState>(shadingKey(assetId));
  if (stored) applyHGRPShading(materials, stored);
  return pristine;
}

const shadingKey = (assetId: string) => `hgrp-shading-${assetId}`;

export function hasMaterialOverrides(groups: readonly CharacterMaterials[]): boolean {
  return groups.some(({ pristine, materials }) =>
    hgrpShadingDiffers(pristine, snapshotHGRPShading(materials)),
  );
}

export function saveCharacterOverrides(groups: readonly CharacterMaterials[]): void {
  for (const { assetId, materials, pristine } of groups) {
    const shading = snapshotHGRPShading(materials);
    // A model nobody tuned keeps following its cooked values
    if (hgrpShadingDiffers(pristine, shading)) writeStored(shadingKey(assetId), shading);
    else forgetStored(shadingKey(assetId));
  }
  countMaterialEdit();
}

export function resetCharacterOverrides(groups: readonly CharacterMaterials[]): void {
  for (const { assetId, materials, pristine } of groups) {
    forgetStored(shadingKey(assetId));
    applyHGRPShading(materials, pristine);
  }
  countMaterialEdit();
}

export function exportCharacterOverrides(
  character: HGRPStageCharacter,
  groups: readonly CharacterMaterials[],
): void {
  const own = groups.find(({ source }) => source === undefined);
  const worn = groups.filter(({ source }) => source !== undefined);
  const shading: CharacterShading = {
    ...snapshotHGRPShading(own?.materials ?? []),
    ...(worn.length > 0 && {
      worn: Object.fromEntries(
        worn.map(({ assetId, materials }) => [assetId, snapshotHGRPShading(materials)]),
      ),
    }),
  };
  downloadJson(`${character.assetId}-shading.json`, shading);
}

export function importCharacterOverrides(
  groups: readonly CharacterMaterials[],
  onApplied: () => void,
): void {
  openJson<CharacterShading>((state) => {
    for (const { assetId, source, materials } of groups) {
      const shading = source === undefined ? state : state?.worn?.[assetId];
      if (shading) applyHGRPShading(materials, shading);
    }
    onApplied();
    countMaterialEdit();
  });
}

export {
  applyHGRPPlacement,
  hgrpMaterialTunables,
  hgrpRefreshPermutation,
  hgrpStage,
  resetHGRPPlacement,
  setHGRPWeaponVisible,
};
