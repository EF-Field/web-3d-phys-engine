import type { ServicePool } from '@workers/pool';
import { World } from '@ecs';
import { bootApp, type CameraConfig, type DebugChrome, type StageSetup } from './app/boot';
import type { AppServices } from './game/workers';
import { createFactoryStage, FACTORY_CAMERA } from './stages/factory';
import { createGeometryStage } from './stages/geometry';
import { createGLTFStage } from './stages/gltf';
import { createHGRPStage, HGRP_CAMERA, hgrpRendererExtensions } from './stages/hgrp';
import { createParticlesStage, PARTICLES_CAMERA } from './stages/particles';
import {
  createReactionStage,
  REACTION_CAMERA,
  reactionRendererExtensions,
} from './stages/reaction';
import { createWuwaStage, WUWA_CAMERA, wuwaRendererExtensions } from './stages/wuwa';
import { mountCameraPanel } from './ui/cameraPanel';
import { registerDebugTab } from './ui/debugPanel';
import { createEntityTab } from './ui/entityTab';
import { mountFactoryUI } from './ui/factory/mount';
import { mountHGRPWorkbench } from './ui/hgrp/mount';
import { mountWuwaWorkbench } from './ui/wuwa/mount';
import type { RendererExtensions } from '@renderer/webGPU/core/materialFamily';
import { mountReactionUI } from './ui/reaction/mount';
import { mountShortcutHint } from './ui/shortcuts';
import { createSpawnTab } from './ui/spawnTab';
// import { createEndfieldStage } from './stages/endfield';
// import { createPMXAnimationExample } from './stages/pmxAnimationExample';
// import { createPMXModelStage } from './stages/pmxModel';
// import { createZZZPMXModelStage } from './stages/zzz';

// The development entry: every stage, picked with `?stage=` (hgrp.html is the HGRP-only entry)

// Start the application when the page loads
window.addEventListener('load', () => {
  // new PhysicsEngineApp();
  void bootApp({
    stage: createStage,
    camera: stageCameraConfig[stage],
    debugChrome,
    // The factory's grid starts at the origin, where the axes would stand among the buildings;
    // the HGRP workbench shows them on request
    coordinate: stage !== 'factory' && stage !== 'hgrp' && stage !== 'wuwa',
    // The HGRP workbench frames its subject itself; a marker at the orbit target only covers it.
    // The factory's tools take the marker's key
    targetIndicator: stage !== 'hgrp' && stage !== 'factory' && stage !== 'wuwa',
    // The factory frames no character, and its digits are the build hotbar
    cameraShortcuts: stage !== 'factory',
    rendererExtensions: rendererExtensions(),
  });
});

type Stage =
  | 'geometry'
  | 'pmxModel'
  | 'zzz'
  | 'endfield'
  | 'pmxAnimationExample'
  | 'gltfModel'
  | 'hgrp'
  | 'particles'
  | 'factory'
  | 'reaction'
  | 'wuwa';

const stages: Stage[] = [
  'geometry',
  'pmxModel',
  'zzz',
  'endfield',
  'pmxAnimationExample',
  'gltfModel',
  'hgrp',
  'particles',
  'factory',
  'reaction',
  'wuwa',
];

function resolveStage(): Stage {
  const requested = new URLSearchParams(window.location.search).get('stage');
  if (requested) {
    if (stages.includes(requested as Stage)) {
      return requested as Stage;
    }
    console.warn(`[main] unknown stage "${requested}", available: ${stages.join(', ')}`);
  }
  return stages[0];
}

const stage: Stage = resolveStage();

// The gltf test scene is laid out around the origin; the default framing looks at [0, 10, 8].
// Distances are paired with the lens: halving the field of view doubles the distance that
// frames the same subject (d = d0 * tan(fov0/2) / tan(fov/2)), so these were rescaled with the
// default lens going from 90 to 50 degrees. The character stage takes a longer lens still —
// a showcase screen frames a face without the edge stretch a wide angle gives it.
const stageCameraConfig: Partial<Record<Stage, CameraConfig>> = {
  gltfModel: { target: [0, 0.5, 0], distance: 34, elevationDegrees: 18 },
  endfield: { target: [0, 10, 0], distance: 60, elevationDegrees: 8 },
  hgrp: HGRP_CAMERA,
  particles: PARTICLES_CAMERA,
  factory: FACTORY_CAMERA,
  reaction: REACTION_CAMERA,
  wuwa: WUWA_CAMERA,
};

// For the stages without UI of their own
const debugChrome: DebugChrome = {
  register(world) {
    // Registered after the stage so its own tabs keep the rail's first slot; the entity list
    // reads the world at mount time, so registration order does not affect what it shows.
    registerDebugTab(createEntityTab(world));
    registerDebugTab(createSpawnTab(world));
  },
  mount(camera) {
    // Camera parameters, editable (top-left); the key list in the corner
    mountCameraPanel(camera);
    mountShortcutHint();
  },
};

async function createStage(
  world: World,
  workers: ServicePool<AppServices>,
): Promise<StageSetup | undefined> {
  switch (stage) {
    case 'geometry':
      await createGeometryStage(world);
      break;
    // case 'pmxModel':
    //   await createPMXModelStage(world);
    //   break;
    // case 'zzz':
    //   await createZZZPMXModelStage(world);
    //   break;
    // case 'pmxAnimationExample':
    //   await createPMXAnimationExample(world);
    //   break;
    // await createEndfieldStage(world);
    case 'gltfModel':
      await createGLTFStage(world);
      break;
    case 'particles':
      await createParticlesStage(world, workers);
      break;
    case 'wuwa':
      return createWuwaStage(world, mountWuwaWorkbench, workers);
    case 'reaction':
      return createReactionStage(world, mountReactionUI);
    case 'factory':
      return createFactoryStage(world, mountFactoryUI, workers);
    case 'endfield':
    case 'hgrp':
      return createHGRPStage(world, mountHGRPWorkbench, workers);
    default:
      break;
  }
}

// Every stage may draw the HGRP effect library's materials, and the wuwa characters'. The HGRP
// and reaction sets hand over the same reaction library: the renderer takes it once
function rendererExtensions(): RendererExtensions {
  const hgrp = hgrpRendererExtensions();
  return {
    ...hgrp,
    ...reactionRendererExtensions(),
    materialFamilies: [
      ...(hgrp.materialFamilies ?? []),
      ...(wuwaRendererExtensions().materialFamilies ?? []),
    ],
  };
}
