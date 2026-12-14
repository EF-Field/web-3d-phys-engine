import { mat4, quat } from 'gl-matrix';
import { InstanceRenderComponent } from '@ecs/components/rendering/InstanceRenderComponent';
import type { World } from '@ecs/core/ecs/World';
import { createScenery, createSceneryPieces, type SceneryGround } from '@ecs/entities/scenery';
import { createTerrain, type TerrainParams } from '@ecs/entities/terrain';
import { loadHGRPScene, readHGRPSceneList } from '@hgrp/prefabs/scene';
import { AssetLoader } from '@renderer/webGPU/core/AssetLoader';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import { createStore } from 'zustand/vanilla';

import { applyFloorSettings, floorSettings } from '../backdrop';
import { hgrpContent, hgrpStage } from './characters';
import { setHGRPSky } from './environment';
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
}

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
  // The set whose parts are being fetched
  loading: HGRPSceneryId | undefined;
  // The asset set's static scenes, listed once it is open
  scenes: readonly HGRPSceneEntry[];
}

export const hgrpScenery = createStore<HGRPSceneryState>()(() => ({
  selected: 'none',
  loading: undefined,
  scenes: [],
}));

/** Lists the open asset set's static scenes beside the catalog sets. */
export async function listHGRPScenes(): Promise<void> {
  const scenes = await readHGRPSceneList(hgrpContent().assets);
  hgrpScenery.setState({
    scenes: scenes.map(({ id, name, file }) => ({ id: `scene:${id}`, name, file })),
  });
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
 * A selection that a newer one overtakes while it waits for its turn is skipped.
 */
export function selectHGRPScenery(world: World, id: HGRPSceneryId | 'none'): Promise<void> {
  hgrpScenery.setState({ selected: id });
  const run = selections.then(() => {
    if (hgrpScenery.getState().selected === id) return showHGRPScenery(world, id);
  });
  selections = run.catch(() => {});
  return run;
}

async function showHGRPScenery(world: World, id: HGRPSceneryId | 'none'): Promise<void> {
  const shown = [...world.getEntitiesWithComponents([InstanceRenderComponent])].filter((entity) =>
    entity.getLabel().startsWith(LABEL_PREFIX),
  );
  if (shown.some((entity) => entity.getLabel() === LABEL_PREFIX + id)) return;
  for (const entity of shown) world.removeEntity(entity);

  const scene = hgrpScenery.getState().scenes.find((entry) => entry.id === id);
  if (scene) return showHGRPScene(world, scene);
  const scenery = HGRP_SCENERY.find((entry) => entry.id === id);
  if (scenery) floorSettings.mode = 'hidden';
  else if (shown.length > 0 && floorSettings.mode === 'hidden') floorSettings.mode = 'checker';
  applyFloorSettings();
  setHGRPSky({ openAir: scenery?.sky ?? false });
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

// A published scene is placed with its spawn point on the stage's ground at the origin. It is
// open to the sky (its windows and open courts show the environment) and declares no ground: the
// cooked scene carries nothing that tells a floor from a wall.
async function showHGRPScene(world: World, entry: HGRPSceneEntry): Promise<void> {
  floorSettings.mode = 'hidden';
  applyFloorSettings();
  setHGRPSky({ openAir: true });
  const { globalScale, groundY } = hgrpStage;
  hgrpScenery.setState({ loading: entry.id });
  try {
    const loaded = await loadHGRPScene(hgrpContent().assets, entry.file, ({ spawn }) => {
      const placement = mat4.fromTranslation(mat4.create(), [0, groundY, 0]);
      mat4.scale(placement, placement, [globalScale, globalScale, globalScale]);
      const [x, y, z] = spawn.position;
      return mat4.translate(placement, placement, [-x, -y, -z]);
    });
    createSceneryPieces(world, {
      label: LABEL_PREFIX + entry.id,
      pieces: loaded.pieces,
      assets: loaded.assets,
      ...stageSceneryProps(globalScale),
    });
  } finally {
    hgrpScenery.setState({ loading: undefined });
  }
}

function scenePartAssetId(part: ScenePart): string {
  return `scenery_${part.name}`;
}

async function loadScenePart(part: ScenePart): Promise<void> {
  const assetId = scenePartAssetId(part);
  if (assetRegistry.getAssetDescriptor(assetId)) return;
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
