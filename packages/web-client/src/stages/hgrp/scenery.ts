import { mat4, quat } from 'gl-matrix';
import { ColliderComponent } from '@ecs/components/physics/ColliderComponent';
import { InstanceRenderComponent } from '@ecs/components/rendering/InstanceRenderComponent';
import { LightSource3DComponent } from '@ecs/components/rendering/LightSource3DComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { createScenery, createSceneryPieces, type SceneryGround } from '@ecs/entities/scenery';
import { preloadEntities } from '@ecs/systems/rendering/preload';
import { isMobileDevice } from '@ecs/utils/platform';
import { createTerrain, type TerrainParams } from '@ecs/entities/terrain';
import { srgbToLinear } from '@hgrp/frames';
import { HGRP_CUTSCENE_SCENE, type HGRPScene } from '@hgrp/formats/scene';
import {
  addHGRPSceneLights,
  type HGRPLoadedScene,
  type HGRPSceneProgress,
  loadHGRPScene,
  readHGRPSceneList,
} from '@hgrp/prefabs/scene';
import { AssetLoader } from '@renderer/webGPU/core/AssetLoader';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import { bloomSettings } from '@renderer/webGPU/renderer/passes/BloomPass';
import { createStore } from 'zustand/vanilla';

import { applyFloorSettings, floorSettings } from '../backdrop';
import { hgrpContent, hgrpStage } from './characters';
import { hgrpEnvironment, setHGRPSky } from './environment';
import { groundTileGLB } from './groundTile';

// The sets a character can stand in: static glTF models authored in metres with their floor at
// y = 0, placed in the stage's layout frame (its global scale and ground height) like the
// characters. An open-air set shows the look's environment as its sky and opens with the look it
// names; any other look can be picked after. A set is a list of parts, each a model placed one or
// more times (a part placed many times is still one draw per primitive). The stage's own floor
// plane is hidden while one is shown.

interface ScenePlacement {
  // Layout metres on the ground plane
  at: [x: number, z: number];
  // Degrees about +Y
  yaw?: number;
  scale?: number;
}

type ScenePartSource =
  | { kind: 'gltf'; url: string }
  // A Poly Haven texture set tiled as ground (groundTile.ts): `metres` is the set's real-world size
  | { kind: 'ground'; texture: string; metres: number };

interface ScenePart {
  // Names the part's registered asset, so a part shared by two sets is loaded once
  name: string;
  source: ScenePartSource;
  placements: readonly ScenePlacement[];
  ground?: SceneryGround;
}

const POLYHAVEN = import.meta.env.VITE_POLYHAVEN_ASSETS_BASE;

function polyHavenModel(id: string, placements: readonly ScenePlacement[]): ScenePart {
  return {
    name: id,
    source: { kind: 'gltf', url: `${POLYHAVEN}/${id}/${id}_1k.gltf` },
    placements,
  };
}

function groundGrid(tile: number, tilesPerSide: number): ScenePlacement[] {
  const first = (-(tilesPerSide - 1) / 2) * tile;
  return Array.from({ length: tilesPerSide * tilesPerSide }, (_, i) => ({
    at: [first + (i % tilesPerSide) * tile, first + Math.floor(i / tilesPerSide) * tile],
  }));
}

const FOREST_GROUND_METRES = 3.15;
// How far the land's flat middle lies below a set's ground that covers it
const TERRAIN_DROP_METRES = 0.02;

export const HGRP_SCENERY = [
  {
    id: 'sponza',
    sky: false,
    parts: [
      {
        name: 'sponza',
        // Khronos glTF sample (CC BY 3.0, Crytek / Frank Meinl): fetched like stages/gltf.ts
        source: {
          kind: 'gltf',
          url: `${import.meta.env.VITE_GLTF_SAMPLES_BASE}/Sponza/glTF/Sponza.gltf`,
        },
        placements: [{ at: [0, 0] }],
        // The courtyard floor, its kerbs and steps, the gallery floor
        ground: [
          { mesh: 0, primitive: 46 },
          { mesh: 0, primitive: 45 },
          { mesh: 0, primitive: 9 },
        ],
      },
    ],
  },
  {
    // Open air under the environment alone: a forest-floor patch with rocks, a fallen trunk
    // and ferns around the characters. Poly Haven assets, all CC0.
    id: 'meadow',
    sky: true,
    look: 'day',
    // Hills beyond the ground patch and mountains on the horizon; the mesh begins under the
    // patch, its flat middle reaching past the patch's corners
    terrain: {
      params: {
        seed: 7,
        flat: 30,
        ramp: 60,
        radius: 8000,
        hill: 25,
        mountain: 700,
        feature: 120,
      },
      inner: 17,
    },
    parts: [
      {
        name: 'ground_forest_ground_04',
        source: { kind: 'ground', texture: 'forest_ground_04', metres: FOREST_GROUND_METRES },
        placements: groundGrid(FOREST_GROUND_METRES, 12),
        ground: 'all',
      },
      polyHavenModel('boulder_01', [
        { at: [-4.5, -6], yaw: 30, scale: 1.6 },
        { at: [6, -7.5], yaw: 200, scale: 2.4 },
      ]),
      polyHavenModel('namaqualand_boulder_02', [
        { at: [7.5, -1.5], yaw: 70, scale: 1.2 },
        { at: [-7.5, 1], yaw: 150 },
      ]),
      polyHavenModel('dead_tree_trunk', [{ at: [-2.5, -4], yaw: 20 }]),
      polyHavenModel('fern_02', [
        { at: [-2, -2.2], yaw: 0, scale: 1.2 },
        { at: [2.6, -2.8], yaw: 90 },
        { at: [-5.2, -4], yaw: 45, scale: 1.5 },
        { at: [5.8, -5], yaw: 160, scale: 1.3 },
        { at: [3.6, 2.4], yaw: 250 },
        { at: [-3.4, 2.2], yaw: 300, scale: 1.1 },
      ]),
    ],
  },
] as const satisfies readonly {
  id: string;
  sky: boolean;
  look?: string;
  parts: readonly ScenePart[];
  // The land about the set (createTerrain): its shape, and where its mesh begins, metres
  terrain?: { params: TerrainParams; inner: number };
}[];

// A catalog set, or a static scene the asset set publishes (`scene:<id>`)
export type HGRPSceneryId = (typeof HGRP_SCENERY)[number]['id'] | `scene:${string}`;

export interface HGRPSceneEntry {
  id: `scene:${string}`;
  name: string;
  file: string;
  // The look it opens with
  look?: string;
  // How far it is turned about its spawn point, degrees
  yaw?: number;
}

// The set the stage opens on, of an asset set that has it
const OPENING_SCENE = 'indie_dg004';
// How published scenes are shown. A figure enters a level looking at what it is about, and on the
// stage looks at the camera: a level turned round has that behind the figure, in the picture.
const SCENE_VIEWS: Readonly<Record<string, Pick<HGRPSceneEntry, 'look' | 'yaw'>>> = {
  [OPENING_SCENE]: { look: 'day', yaw: 180 },
};

const LABEL_PREFIX = 'scenery:';
// The circle about the camera's target a set is cleared from (its ground excepted), as a
// fraction of the view's half height
const CAMERA_CLEARANCE = 0.7;
// How far a set's collision surface may stray from the drawn one, in metres: under what a foot
// can feel, far above a scanned model's triangle size
const COLLISION_TOLERANCE_METRES = 0.0125;

// What the stage asks of every set it shows, whatever its source
function stageSceneryProps(globalScale: number) {
  return {
    cameraClearance: CAMERA_CLEARANCE,
    collisionTolerance: COLLISION_TOLERANCE_METRES * globalScale,
  };
}

export interface HGRPSceneryState {
  // The set last asked for
  selected: HGRPSceneryId | 'none';
  // The state of the set last asked for, its default once loaded where none was named, and the
  // states the set shown has (a room's star ratings)
  variant: string | undefined;
  variants: readonly string[];
  // The set whose parts are being fetched
  loading: HGRPSceneryId | undefined;
  // How far its files have come; undefined where that is not known, and once they are all in
  progress: HGRPSceneProgress | undefined;
  // The asset set's static scenes, listed once it is open
  scenes: readonly HGRPSceneEntry[];
}

// The levels cut for one cutscene each, full of gaps from anywhere but its cameras: never offered
// as a set to stand in
let cutsceneScenes: readonly HGRPSceneEntry[] = [];

/**
 * Whether the story's cutscenes can play in their levels: a level is around a gigabyte, far too much
 * to send anyone, so only a local page has them, of a set that holds some.
 */
export const hasHGRPCutsceneLevels = (): boolean =>
  import.meta.env.DEV && cutsceneScenes.length > 0;

export const hgrpScenery = createStore<HGRPSceneryState>()(() => ({
  selected: 'none',
  variant: undefined,
  variants: [],
  loading: undefined,
  progress: undefined,
  scenes: [],
}));

/** Lists the open asset set's static scenes beside the catalog sets. */
export async function listHGRPScenes(): Promise<void> {
  const scenes = await readHGRPSceneList(hgrpContent().assets);
  const entries = (cut: boolean) =>
    scenes
      .filter(({ kind }) => (kind === HGRP_CUTSCENE_SCENE) === cut)
      .map(({ id, name, file }): HGRPSceneEntry => ({
        id: `scene:${id}`,
        name,
        file,
        ...SCENE_VIEWS[id],
      }));
  cutsceneScenes = entries(true);
  hgrpScenery.setState({ scenes: entries(false) });
}

/**
 * The set the stage opens on: the one the user chose, else the stage's own; none when the asset
 * set does not have it, and on a phone, whose memory a set's textures can exhaust.
 */
export function openingHGRPScenery(chosen?: HGRPSceneryId | 'none'): HGRPSceneryId | 'none' {
  if (chosen !== undefined && hasHGRPScenery(chosen)) return chosen;
  if (isMobileDevice()) return 'none';
  const id = `scene:${OPENING_SCENE}` as const;
  return hasHGRPScenery(id) ? id : 'none';
}

function hasHGRPScenery(id: HGRPSceneryId | 'none'): boolean {
  return (
    id === 'none' ||
    [...HGRP_SCENERY, ...hgrpScenery.getState().scenes].some((entry) => entry.id === id)
  );
}

/** The look a set opens with, when it names one. */
export function lookOfHGRPScenery(id: HGRPSceneryId | 'none'): string | undefined {
  const set = HGRP_SCENERY.find((entry) => entry.id === id);
  if (set) return 'look' in set ? set.look : undefined;
  return hgrpScenery.getState().scenes.find((entry) => entry.id === id)?.look;
}

// Selections run one after another, so a set is only ever removed once it is built: a set built
// and then replaced gives its assets back through the entity's release (InstanceRenderComponent
// → AssetRegistry → the resource graph), whereas a set abandoned mid-load would leave its
// registered assets with no user to release them.
let selections: Promise<void> = Promise.resolve();

/**
 * Shows one set (replacing the one shown), or none. The replaced set leaves with its entities:
 * removing them releases their instance buffers (the entity's resource root) and their models,
 * whose textures and GPU copies are evicted with their last user at the renderer's next collect.
 * A selection that a newer one overtakes while it waits for its turn is skipped. `variant` is the
 * state of a set that has several; absent, the set's first.
 */
export function selectHGRPScenery(
  world: World,
  id: HGRPSceneryId | 'none',
  variant?: string,
): Promise<void> {
  const { selected, variants } = hgrpScenery.getState();
  hgrpScenery.setState({ selected: id, variant, variants: selected === id ? variants : [] });
  return inTurn(async () => {
    const asked = hgrpScenery.getState();
    if (asked.selected === id && asked.variant === variant) {
      await showHGRPScenery(world, id, variant);
    }
  });
}

function inTurn<T>(task: () => Promise<T>): Promise<T> {
  const run = selections.then(task);
  selections = run.then(
    () => {},
    () => {},
  );
  return run;
}

// What the set shown changed of the picture, to put back when it leaves
let leaveRoom = () => {};

function shownSet(world: World): Entity[] {
  return [InstanceRenderComponent, LightSource3DComponent].flatMap((component) =>
    [...world.getEntitiesWithComponents([component])].filter((entity) =>
      entity.getLabel().startsWith(LABEL_PREFIX),
    ),
  );
}

async function showHGRPScenery(
  world: World,
  id: HGRPSceneryId | 'none',
  variant: string | undefined,
): Promise<void> {
  const shown = shownSet(world);
  const label = setLabel(id, variant);
  if (shown.some((entity) => entity.getLabel() === label)) return;
  for (const entity of shown) world.removeEntity(entity);
  leaveRoom();
  leaveRoom = () => {};

  const scene = hgrpScenery.getState().scenes.find((entry) => entry.id === id);
  if (scene) return showHGRPScene(world, scene, variant);
  const scenery = HGRP_SCENERY.find((entry) => entry.id === id);
  if (scenery) floorSettings.mode = 'hidden';
  else if (shown.length > 0 && floorSettings.mode === 'hidden') floorSettings.mode = 'checker';
  applyFloorSettings();
  setHGRPSky({ openAir: scenery?.sky ?? false, floating: false });
  if (!scenery) return;

  const parts: readonly ScenePart[] = scenery.parts;
  hgrpScenery.setState({ loading: scenery.id });
  try {
    await Promise.all(parts.map(loadScenePart));
  } finally {
    hgrpScenery.setState({ loading: undefined });
  }
  const { globalScale, groundY } = hgrpStage;
  for (const part of parts) {
    createScenery(world, {
      label: LABEL_PREFIX + id,
      assetId: scenePartAssetId(part),
      placements: part.placements.map(({ at, yaw = 0, scale = 1 }) =>
        mat4.fromRotationTranslationScale(
          mat4.create(),
          quat.fromEuler(quat.create(), 0, yaw, 0),
          [at[0] * globalScale, groundY, at[1] * globalScale],
          [globalScale * scale, globalScale * scale, globalScale * scale],
        ),
      ),
      ground: part.ground,
      ...stageSceneryProps(globalScale),
    });
  }
  if ('terrain' in scenery) {
    createTerrain(world, {
      label: LABEL_PREFIX + id,
      params: scenery.terrain.params,
      inner: scenery.terrain.inner,
      unit: globalScale,
      // Just below the set's own ground where the two overlap
      groundY: groundY - TERRAIN_DROP_METRES * globalScale,
    });
  }
}

const setLabel = (id: string, variant: string | undefined) =>
  LABEL_PREFIX + id + (variant === undefined ? '' : `@${variant}`);

// A published scene is placed with its spawn point on the stage's ground at the origin. One
// without lights of its own is open to the sky (its windows and open courts show the
// environment) and ends where its geometry does; a room is closed.
async function showHGRPScene(
  world: World,
  entry: HGRPSceneEntry,
  variant: string | undefined,
): Promise<void> {
  hgrpScenery.setState({ loading: entry.id });
  try {
    const loaded = await loadHGRPScene(hgrpContent().assets, entry.file, {
      variant,
      onProgress: atReadingRate((progress) =>
        hgrpScenery.setState({
          progress: progress.done === progress.total ? undefined : progress,
        }),
      ),
      placement: ({ spawn: { position: at } }) => stageFrame([-at[0], -at[1], -at[2]], entry.yaw),
    });
    const label = setLabel(entry.id, loaded.variant);
    const pieces = createSceneryPieces(world, {
      label,
      pieces: loaded.pieces,
      assets: loaded.assets,
      ...stageSceneryProps(hgrpStage.globalScale),
      // A room is wide enough to orbit in, and its floor, not told from its walls, would be
      // cleared with them
      ...(loaded.scene.lights && { cameraClearance: undefined }),
    });
    // The stage's floor stays in the picture until the set can be drawn
    const standing = switchOf(pieces);
    standing.off();
    try {
      await preloadEntities([pieces]);
    } catch (error) {
      world.removeEntity(pieces);
      throw error;
    }
    floorSettings.mode = 'hidden';
    applyFloorSettings();
    setHGRPSky({ openAir: !loaded.scene.lights, floating: true });
    standing.back();
    addHGRPSceneLights(world, loaded, label);
    leaveRoom = applyRoomBloom(loaded.scene);
    const { selected, variant: asked } = hgrpScenery.getState();
    if (selected === entry.id) {
      hgrpScenery.setState({
        variants: loaded.scene.variants ?? [],
        // One asked for meanwhile waits its turn
        variant: asked === variant ? loaded.variant : asked,
      });
    }
  } finally {
    hgrpScenery.setState({ loading: undefined, progress: undefined });
  }
}

const REPORT_MS = 100;

/**
 * A load is heard of at every chunk of thousands of files: hands on what a reader can follow, and
 * the end.
 */
export function atReadingRate(
  report: (progress: HGRPSceneProgress) => void,
): (progress: HGRPSceneProgress) => void {
  let told = 0;
  return (progress) => {
    const now = performance.now();
    if (progress.done < progress.total && now - told < REPORT_MS) return;
    told = now;
    report(progress);
  };
}

/**
 * Layout metres, from a point of them, to the world: the stage's scale on its ground, turned by
 * `yaw` degrees about the point.
 */
function stageFrame(origin: [number, number, number], yaw = 0): mat4 {
  const { globalScale, groundY } = hgrpStage;
  const frame = mat4.fromTranslation(mat4.create(), [0, groundY, 0]);
  mat4.scale(frame, frame, [globalScale, globalScale, globalScale]);
  mat4.rotateY(frame, frame, (yaw * Math.PI) / 180);
  return mat4.translate(frame, frame, origin);
}

// Blooms as a room's volume has it. Returns what puts the look's own bloom back, leaving alone
// what was changed since.
function applyRoomBloom({ bloom }: HGRPScene): () => void {
  if (!bloom) return () => {};
  const room = {
    threshold: srgbToLinear(bloom.threshold),
    intensity: bloom.intensity,
    // URP's slider (BloomPass bloomSettings.scatter)
    scatter: 0.05 + 0.9 * bloom.scatter,
  };
  const { threshold, intensity, scatter } = bloomSettings;
  const before = { threshold, intensity, scatter };
  Object.assign(bloomSettings, room);
  return () => {
    for (const key of ['threshold', 'intensity', 'scatter'] as const) {
      if (bloomSettings[key] === room[key]) bloomSettings[key] = before[key];
    }
  };
}

/** A scene standing by for a cutscene, the set on the stage kept behind it. */
export interface HGRPCutsceneSet {
  /** Puts it up in place of the stage's set, floor and sky. */
  show(): void;
  /** Takes it off the world, and what it stood in for is there again if it was up. */
  remove(): void;
}

/**
 * Loads a published scene for a cutscene to play in, its spawn point where the cutscene has its
 * origin. Undefined when the asset set does not have it.
 */
export async function loadHGRPCutsceneSet(
  world: World,
  id: string,
  variant: string | undefined,
  onProgress?: (progress: HGRPSceneProgress) => void,
): Promise<HGRPCutsceneSet | undefined> {
  const entry = [...hgrpScenery.getState().scenes, ...cutsceneScenes].find(
    (scene) => scene.id === `scene:${id}`,
  );
  if (!entry) return undefined;
  // In turn with the selections, whose set it hides
  const loaded = await inTurn(() =>
    loadHGRPScene(hgrpContent().assets, entry.file, {
      variant,
      onProgress,
      placement: ({ spawn: { position: at } }) => stageFrame([-at[0], -at[1], -at[2]]),
    }),
  );
  const pieces = standBy(world, loaded);
  const standing = switchOf(pieces);
  standing.off();
  try {
    await preloadEntities([pieces]);
  } catch (error) {
    world.removeEntity(pieces);
    throw error;
  }
  return cutsceneSet(world, loaded, pieces, standing);
}

const cutsceneSetLabel = ({ scene }: HGRPLoadedScene) => `cutscene set ${scene.id}`;

// On the world, so that its assets have a user to release them
function standBy(world: World, loaded: HGRPLoadedScene): Entity {
  return createSceneryPieces(world, {
    label: cutsceneSetLabel(loaded),
    pieces: loaded.pieces,
    assets: loaded.assets,
    ...stageSceneryProps(hgrpStage.globalScale),
    // The camera's path through it is the cutscene's own, as is everyone's who acts in it
    cameraClearance: undefined,
    solid: false,
  });
}

function cutsceneSet(
  world: World,
  loaded: HGRPLoadedScene,
  pieces: Entity,
  standing: EntitySwitch,
): HGRPCutsceneSet {
  let lights: Entity[] = [];
  let giveBack = () => {};
  return {
    show() {
      const stage = shownSet(world).map(switchOf);
      const { mode } = floorSettings;
      const { openAir, floating } = hgrpEnvironment;
      for (const set of stage) set.off();
      floorSettings.mode = 'hidden';
      applyFloorSettings();
      setHGRPSky({ openAir: !loaded.scene.lights, floating: true });
      const unbloom = applyRoomBloom(loaded.scene);
      lights = addHGRPSceneLights(world, loaded, cutsceneSetLabel(loaded));
      standing.back();
      giveBack = () => {
        unbloom();
        setHGRPSky({ openAir, floating });
        floorSettings.mode = mode;
        applyFloorSettings();
        for (const set of stage) set.back();
      };
    },
    remove() {
      for (const light of lights) world.removeEntity(light);
      world.removeEntity(pieces);
      giveBack();
      giveBack = () => {};
    },
  };
}

interface EntitySwitch {
  off(): void;
  back(): void;
}

// Takes an entity of a set out of the picture and puts it back as it was
function switchOf(entity: Entity): EntitySwitch {
  const render = entity.tryGetComponent(InstanceRenderComponent);
  const light = entity.tryGetComponent(LightSource3DComponent);
  const collider = entity.tryGetComponent(ColliderComponent);
  const visible = render?.visible ?? true;
  const enabled = light?.enabled ?? true;
  const solid = collider?.enabled ?? true;
  const put = (shown: boolean, lit: boolean, stood: boolean) => {
    if (render) render.visible = shown;
    if (light) light.enabled = lit;
    if (collider) collider.enabled = stood;
  };
  return { off: () => put(false, false, false), back: () => put(visible, enabled, solid) };
}

function scenePartAssetId(part: ScenePart): string {
  return `scenery_${part.name}`;
}

async function loadScenePart(part: ScenePart): Promise<void> {
  const assetId = scenePartAssetId(part);
  if (assetRegistry.reuse(assetId)) return;
  const { source } = part;
  if (source.kind === 'gltf') {
    await AssetLoader.loadAssets([
      { type: 'gltf_model_url', url: source.url, assetId, priority: 'normal' },
    ]);
    return;
  }
  const maps = `${POLYHAVEN}/${source.texture}/textures/${source.texture}`;
  const glb = await groundTileGLB(
    {
      baseColor: `${maps}_diff_1k.jpg`,
      normal: `${maps}_nor_gl_1k.jpg`,
      roughness: `${maps}_rough_1k.jpg`,
    },
    source.metres,
  );
  await AssetLoader.loadGLB({ id: assetId, read: async () => glb }, assetId);
}
