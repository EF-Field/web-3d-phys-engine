import { Input3DComponent } from '@ecs/components/interaction/Input3DComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { Mesh3DComponent } from '@ecs/components/physics/mesh/Mesh3DComponent';
import { ActiveCameraTag } from '@ecs/components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '@ecs/components/rendering/camera/Camera3DComponent';
import { CameraControlComponent } from '@ecs/components/rendering/camera/CameraControlComponent';
import { MaterialComponent } from '@ecs/components/rendering/render/MaterialComponent';
import { MeshRenderComponent } from '@ecs/components/rendering/render/MeshRenderComponent';
import { type Entity } from '@ecs/core/ecs/Entity';
import { World } from '@ecs/core/ecs/World';
import { ClothSystem } from '@ecs/systems/animation/ClothSystem';
import { FacialSystem } from '@ecs/systems/animation/FacialSystem';
import { SkeletalAnimationSystem } from '@ecs/systems/animation/SkeletalAnimationSystem';
import { SkeletonPoseSystem } from '@ecs/systems/animation/SkeletonPoseSystem';
import { SocketSystem } from '@ecs/systems/animation/SocketSystem';
import { ClipEffectSystem } from '@ecs/systems/animation/ClipEffectSystem';
import { SkillEffectSystem } from '@ecs/systems/animation/SkillEffectSystem';
import { ParameterToggleSystem } from '@ecs/systems/animation/ParameterToggleSystem';
import { ParameterVisibilitySystem } from '@ecs/systems/animation/ParameterVisibilitySystem';
import { Input3DSystem } from '@ecs/systems/interaction/Input3DSystem';
import { CharacterMovementSystem } from '@ecs/systems/movement/CharacterMovementSystem';
import { CollisionWorldSystem } from '@ecs/systems/physics/CollisionWorldSystem';
import { FootIKSystem } from '@ecs/systems/animation/FootIKSystem';
import { MotionImpulseSystem } from '@ecs/systems/combat/MotionImpulseSystem';
import { PropActionSystem } from '@ecs/systems/physics/PropActionSystem';
import { RootFrameSystem } from '@ecs/systems/movement/RootFrameSystem';
import { LocomotionAnimSystem } from '@ecs/systems/movement/LocomotionAnimSystem';
import { AttackComboSystem } from '@ecs/systems/combat/AttackComboSystem';
import { CombatModeSystem } from '@ecs/systems/combat/CombatModeSystem';
import { StateSkillSystem } from '@ecs/systems/combat/StateSkillSystem';
import { SkillSpawnSystem } from '@ecs/systems/combat/SkillSpawnSystem';
import { SkillWeaponSystem } from '@ecs/systems/combat/SkillWeaponSystem';
import { PlayerControlSystem } from '@ecs/systems/movement/PlayerControlSystem';
import { SquadFollowSystem } from '@ecs/systems/movement/SquadFollowSystem';
import { Transform3DSystem } from '@ecs/systems/physics/Transform3DSystem';
import { OrbitCameraControlSystem } from '@ecs/systems/rendering/OrbitCameraControlSystem';
import { EffectMeshSystem } from '@ecs/systems/rendering/EffectMeshSystem';
import { FollowCameraSystem } from '@ecs/systems/rendering/FollowCameraSystem';
import { SequenceCameraSystem } from '@ecs/systems/rendering/SequenceCameraSystem';
import { CameraShakeSystem } from '@ecs/systems/rendering/CameraShakeSystem';
import { SkillCameraSystem } from '@ecs/systems/rendering/SkillCameraSystem';
import { EntityRenderVfxSystem } from '@ecs/systems/rendering/EntityRenderVfxSystem';
import { LightGroupSystem } from '@ecs/systems/rendering/LightGroupSystem';
import { ParticleSimulationSystem } from '@ecs/systems/rendering/ParticleSimulationSystem';
import { WebGPURenderSystem } from '@ecs/systems/rendering/WebGPURenderSystem';
import type { RendererExtensions } from '@renderer/webGPU/core/materialFamily';
import { WeatherExposureSystem } from '@ecs/systems/environment/WeatherExposureSystem';
import { DriftFieldSystem } from '@ecs/systems/environment/DriftFieldSystem';
import { PropEmitterSystem } from '@ecs/systems/physics/PropEmitterSystem';
import { PooledPropBackend } from '@ecs/systems/physics/props/pooledBackend';
import { PropWorldSystem } from '@ecs/systems/physics/props/PropWorldSystem';
import { AssetLoader } from '@renderer/webGPU/core/AssetLoader';
import { Game } from '../game/Game';
import { createBackdrop, floorSettings } from '../stages/backdrop';
import { installCameraViews } from '../ui/camera/views';
import { registerShortcut } from '../ui/shortcuts';

// What every page entry shares: the engine systems, the camera, the floor and the debug chrome,
// around one stage the entry picks.

// A stage that mounts its own UI covers what the generic debug chrome (entity/spawn tabs,
// camera pane, key list) would show, and the two would overlap on screen
export interface StageSetup {
  ownsUI?: boolean;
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
  stage: (world: World) => Promise<StageSetup | undefined>;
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

export async function bootApp({
  stage,
  camera: cameraConfig,
  debugChrome,
  coordinate,
  targetIndicator,
  cameraShortcuts,
  rendererExtensions,
}: AppOptions): Promise<Game> {
  document.getElementById('boot-splash')?.remove();
  const rootElement = document.body;

  const game = new Game();
  const world = game.getWorld();

  world.addSystem(new Input3DSystem(rootElement));
  world.addSystem(new Transform3DSystem());
  world.addSystem(new OrbitCameraControlSystem({ targetIndicator }));
  if (targetIndicator) {
    registerShortcut({
      code: 'KeyT',
      key: 'T',
      description: { en: 'Show or hide the orbit target marker', zh: '显示或隐藏环绕目标点标记' },
    });
  }
  world.addSystem(new PlayerControlSystem());
  world.addSystem(new SquadFollowSystem());
  world.addSystem(new CombatModeSystem());
  world.addSystem(new LocomotionAnimSystem());
  world.addSystem(new AttackComboSystem());
  world.addSystem(new SkeletalAnimationSystem());
  world.addSystem(new CollisionWorldSystem());
  world.addSystem(new CharacterMovementSystem());
  world.addSystem(new RootFrameSystem());
  world.addSystem(new FacialSystem());
  world.addSystem(new FootIKSystem());
  world.addSystem(new SkeletonPoseSystem());
  world.addSystem(new ClothSystem());
  world.addSystem(new StateSkillSystem());
  world.addSystem(new SkillSpawnSystem());
  world.addSystem(new SkillWeaponSystem());
  world.addSystem(new ClipEffectSystem());
  world.addSystem(new SkillEffectSystem());
  world.addSystem(new ParameterVisibilitySystem());
  world.addSystem(new ParameterToggleSystem());
  world.addSystem(new WeatherExposureSystem());
  world.addSystem(new DriftFieldSystem());
  world.addSystem(new SocketSystem());
  world.addSystem(new MotionImpulseSystem());
  world.addSystem(new PropEmitterSystem());
  world.addSystem(new PropActionSystem());
  world.addSystem(new PropWorldSystem(() => new PooledPropBackend(game.workers)));
  world.addSystem(new ParticleSimulationSystem());
  world.addSystem(new EffectMeshSystem());
  world.addSystem(new EntityRenderVfxSystem());
  world.addSystem(new LightGroupSystem());
  world.addSystem(new FollowCameraSystem());
  world.addSystem(new SkillCameraSystem());
  world.addSystem(new SequenceCameraSystem());
  world.addSystem(new CameraShakeSystem());
  world.addSystem(new WebGPURenderSystem(rootElement, rendererExtensions));

  const camera = create3DCamera(world, cameraConfig);
  // Presets, focus and reset through the orbit system's view API, plus their keys; installed
  // before the stage so a stage can hand it what to focus on
  installCameraViews(world, camera, cameraShortcuts);
  floorSettings.axes = coordinate;
  createBackdrop(world);

  const setup = await stage(world);

  const chrome = setup?.ownsUI ? undefined : debugChrome;
  chrome?.register(world);

  // Initialize the game
  await game.initialize();

  chrome?.mount(camera);

  game.start();
  setup?.started?.();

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
    near = 0.1,
    far = 1000,

    // Control sensitivity (optimized for better UX)
    zoomSensitivity = 0.002, // Faster zoom
    panSensitivity = 0.01, // Faster panning
    rotationSensitivity = 0.008, // Slightly faster rotation
    moveSpeed = 15.0, // Faster WASD movement

    // Control options
    enablePan = true,
    enableZoom = true,
    enableRotation = true,
    rotateButton = 0,
    panButtons = [2],
    panPlane = 'view',

    // Distance limits
    minDistance = 1,
    maxDistance = 100,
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
