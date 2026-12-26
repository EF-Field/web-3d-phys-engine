import { Input3DComponent } from '@ecs/components/interaction/Input3DComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { Mesh3DComponent } from '@ecs/components/physics/mesh/Mesh3DComponent';
import { ActiveCameraTag } from '@ecs/components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '@ecs/components/rendering/camera/Camera3DComponent';
import { CameraControlComponent } from '@ecs/components/rendering/camera/CameraControlComponent';
import { MaterialComponent } from '@ecs/components/rendering/render/MaterialComponent';
import { MeshRenderComponent } from '@ecs/components/rendering/render/MeshRenderComponent';
import { type Entity } from '@ecs/core/ecs/Entity';
import { systemBundle } from '@ecs/core/ecs/SystemBundle';
import { World } from '@ecs/core/ecs/World';
import { animationSystems } from '@ecs/systems/animation/bundle';
import { combatSystems } from '@ecs/systems/combat/bundle';
import { environmentSystems } from '@ecs/systems/environment/bundle';
import { Input3DSystem } from '@ecs/systems/interaction/Input3DSystem';
import { LifecycleSystem } from '@ecs/systems/core/LifecycleSystem';
import { audioSystems } from '@ecs/systems/audio/bundle';
import { cutsceneSystems } from '@ecs/systems/cutscene/bundle';
import { movementSystems } from '@ecs/systems/movement/bundle';
import { physicsSystems } from '@ecs/systems/physics/bundle';
import { PooledPropBackend } from '@ecs/systems/physics/props/pooledBackend';
import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { OrbitCameraControlSystem } from '@ecs/systems/rendering/OrbitCameraControlSystem';
import { cameraSystems, renderSystems } from '@ecs/systems/rendering/bundle';
import { paramDefaults } from '@renderer/params/schema';
import type { RendererExtensions } from '@renderer/webGPU/core/materialFamily';
import { AssetLoader } from '@renderer/webGPU/core/AssetLoader';
import { afterPresentedFrames } from '@renderer/frame/presented';
import type { ServicePool } from '@workers/pool';
import { Game } from '../game/Game';
import type { AppServices } from '../game/workers';
import { createBackdrop, floorSettings } from '../stages/backdrop';
import { CAMERA_HANDLING_PARAMS } from '../ui/camera/handling';
import { installCameraViews } from '../ui/camera/views';
import { registerShortcut } from '../ui/shortcuts';
import { bootStatus, reportStageFailure } from './bootStatus';

// What every page entry shares: the engine systems, the camera, the floor and the debug chrome,
// around one stage the entry picks.

// A stage that mounts its own UI covers what the generic debug chrome (entity/spawn tabs,
// camera pane, key list) would show, and the two would overlap on screen
export interface StageSetup {
  ownsUI?: boolean;
  // Settles once the stage's asset set is open. A stage mounts its UI and returns without waiting
  // for it, so that the set opens beside the renderer; bootApp resolves after both
  opened?: Promise<void>;
  // Once the game runs: what needs the renderer (a texture decoded for the device's formats)
  // starts here, not in the stage function, which runs before the systems initialize
  started?(): void;
}

// The generic debug UI, supplied by the entries that ship it so the others never bundle it
export interface DebugChrome {
  // Before game.initialize(), once the stage exists
  register(world: World): void;
  // After game.initialize()
  mount(camera: Entity): void;
}

export interface AppOptions {
  // `workers`: the engine's worker pool, for a stage's own work off the main thread
  stage: (world: World, workers: ServicePool<AppServices>) => Promise<StageSetup | undefined>;
  camera?: CameraConfig;
  debugChrome?: DebugChrome;
  // Scene-space debug aids: whether the world axes at the origin show at start (the stage may
  // switch them, floorSettings.axes) and the orbit target marker
  coordinate: boolean;
  targetIndicator: boolean;
  // The camera views' keys (framing, presets on the digits); the views themselves always exist
  cameraShortcuts: boolean;
  // The material families the renderer draws beyond its own
  rendererExtensions?: RendererExtensions;
}

export async function bootApp(options: AppOptions): Promise<Game> {
  try {
    return await openApp(options);
  } catch (error) {
    reportStageFailure(error);
    // Still up when it failed before there was a UI to say so
    const splash = document.getElementById('boot-splash');
    if (splash) {
      splash.className = 'failed';
      splash.textContent = bootStatus.getState().error;
    }
    throw error;
  }
}

async function openApp({
  stage,
  camera: cameraConfig,
  debugChrome,
  coordinate,
  targetIndicator,
  cameraShortcuts,
  rendererExtensions,
}: AppOptions): Promise<Game> {
  const rootElement = document.body;

  const game = new Game();
  const world = game.getWorld();

  world.addSystems(
    systemBundle('engine', [
      new Input3DSystem(rootElement),
      new LifecycleSystem(),
      physicsSystems({
        propBackend: () => new PooledPropBackend(game.workers),
        // ?propChecks: the prop worker's self-checks, warned of on the console
        propChecks: new URLSearchParams(window.location.search).has('propChecks'),
      }),
      movementSystems(),
      cutsceneSystems(),
      combatSystems(),
      animationSystems(),
      environmentSystems(),
      audioSystems(),
      cameraSystems({ targetIndicator }),
      renderSystems({
        rootElement,
        rendererExtensions,
        onDeviceLost: (failure) => {
          game.getGameLoop().stop();
          reportStageFailure(failure);
        },
      }),
    ]),
  );
  if (targetIndicator) {
    registerShortcut({
      code: 'KeyT',
      key: 'T',
      group: 'camera',
      description: { en: 'Show or hide the orbit target marker', zh: '显示或隐藏环绕目标点标记' },
      handler: () =>
        world
          .getSystem<OrbitCameraControlSystem>('OrbitCameraControlSystem', SystemPriorities.INPUT)
          ?.toggleTargetIndicator(),
    });
  }

  const camera = create3DCamera(world, cameraConfig);
  // Presets, focus and reset through the orbit system's view API, plus their keys; installed
  // before the stage so a stage can hand it what to focus on
  installCameraViews(world, camera, cameraShortcuts);
  floorSettings.axes = coordinate;
  createBackdrop(world);

  const setup = await stage(world, game.workers);
  document.getElementById('boot-splash')?.remove();

  const chrome = setup?.ownsUI ? undefined : debugChrome;
  chrome?.register(world);

  const run = async () => {
    await game.initialize();
    chrome?.mount(camera);
    game.start();
    setup?.started?.();
    void afterPresentedFrames(1).then(() => bootStatus.setState({ renderer: true }));
  };
  const open = async () => {
    await setup?.opened;
    bootStatus.setState({ assets: true });
  };
  await Promise.all([run(), open()]);

  // @ts-expect-error - Adding game to window for debugging purposes
  window.game = game;
  // @ts-expect-error - Adding game to window for debugging purposes
  window.assetLoader = AssetLoader;

  return game;
}

// Camera configuration interface for easy parameter adjustment
export interface CameraConfig {
  // Position and orientation
  target?: [number, number, number];
  distance?: number;
  azimuthDegrees?: number; // Horizontal angle (0 = front, 90 = right, 180 = back, 270 = left)
  elevationDegrees?: number; // Vertical angle (0 = horizontal, 90 = straight up, -90 = straight down)

  // Camera properties
  fov?: number;
  aspectRatio?: number;
  near?: number;
  far?: number;

  // Control sensitivity
  zoomSensitivity?: number;
  panSensitivity?: number;
  rotationSensitivity?: number;
  moveSpeed?: number;

  // Control options
  enablePan?: boolean;
  enableZoom?: boolean;
  enableRotation?: boolean;
  rotateButton?: number;
  panButtons?: readonly number[];
  panPlane?: 'view' | 'ground';

  // Distance limits
  minDistance?: number;
  maxDistance?: number;
}

function create3DCamera(world: World, config: CameraConfig = {}) {
  const handling = paramDefaults(CAMERA_HANDLING_PARAMS);
  // Default configuration with easy-to-adjust parameters
  const {
    // Position and orientation
    target = [0, 10, 8],
    distance = 26,
    azimuthDegrees = 0,
    elevationDegrees = 10,

    // Camera properties
    fov = 50,
    aspectRatio = 16 / 9,
    near = handling.near,
    far = handling.far,

    // Control sensitivity
    zoomSensitivity = handling.zoomSensitivity,
    panSensitivity = handling.panSensitivity,
    rotationSensitivity = handling.rotationSensitivity,
    moveSpeed = handling.moveSpeed,

    // Control options
    enablePan = handling.enablePan,
    enableZoom = handling.enableZoom,
    enableRotation = handling.enableRotation,
    rotateButton = 0,
    panButtons = [2],
    panPlane = 'view',

    // Distance limits
    minDistance = handling.minDistance,
    maxDistance = handling.maxDistance,
  } = config;

  // Convert degrees to radians
  const azimuth = (azimuthDegrees * Math.PI) / 180;
  const elevation = (elevationDegrees * Math.PI) / 180;

  // Calculate initial position using spherical coordinates
  const position: [number, number, number] = [
    target[0] + distance * Math.cos(elevation) * Math.sin(azimuth),
    target[1] + distance * Math.sin(elevation),
    target[2] + distance * Math.cos(elevation) * Math.cos(azimuth),
  ];

  // Create camera entity
  const camera = world.createEntity('camera');
  camera.setLabel('camera');

  // Add camera component
  camera.addComponent(
    world.createComponent(Camera3DComponent, {
      fov,
      aspectRatio,
      near,
      far,
      projectionMode: 'perspective',
      cameraMode: 'custom',
      controlMode: 'orbit',
      target,
    }),
  );

  // Add transform component
  camera.addComponent(
    world.createComponent(Transform3DComponent, {
      position,
      rotation: [0, 0, 0],
    }),
  );

  // Add control component with configured parameters
  const controlComponent = world.createComponent(CameraControlComponent, {
    mode: 'orbit',
    config: {
      orbit: {
        target,
        distance,
        minDistance,
        maxDistance,
        panSensitivity,
        zoomSensitivity,
        rotationSensitivity,
        moveSpeed,
        enablePan,
        enableZoom,
        enableRotation,
        rotateButton,
        panButtons,
        panPlane,
      },
    },
  });

  // Set initial orbit state with custom angles before adding to camera, and remember it as
  // the view a reset returns to
  (controlComponent as CameraControlComponent).updateOrbitState({ azimuth, elevation, distance });
  (controlComponent as CameraControlComponent).setOrbitHome();

  camera.addComponent(controlComponent);

  // Add input component
  camera.addComponent(world.createComponent(Input3DComponent, {}));

  // Mark as active camera
  camera.addComponent(world.createComponent(ActiveCameraTag, {}));

  // Add camera to world
  world.addEntity(camera);

  return camera;
}

// Create camera debug panel
