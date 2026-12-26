import { World } from '@ecs/core/ecs/World';
import { ImageWorkers } from '@renderer/capture/pool';
import type { ServicePool } from '@workers/pool';
import type { RendererExtensions } from '@renderer/webGPU/core/materialFamily';
import { createReactionShaderLibrary } from '@reaction/render/library';
import { createHGRPMaterialFamily } from '@hgrp/render/family';
import { sceneSettings } from '@renderer/webGPU/renderer/sceneSettings';

import type { CameraConfig } from '../../app/boot';
import type { AppServices } from '../../game/workers';
import { cameraViews } from '../../ui/camera/views';
import { applyFloorSettings } from '../backdrop';
import { resetHGRPStage } from './characters';
import { listHGRPScenes } from './scenery';
import { listHGRPCutscenes } from './cutscene';
import { installHGRPFocus } from './focus';
import { hgrpEnvironment, selectHGRPEnvironment } from './environment';
import { captureStudioLook } from './lookPresets';
import { openDefaultLook } from '../../ui/hgrp/store';
import { installHGRPAutomation } from './automation';
import { installCapture } from '../../ui/hgrp/capture';
import { installHGRPWeather } from './weather';
import { installHGRPWorldActions } from './air';
import { installHGRPFieldViews } from './attractors';
import { installHGRPControlCommands } from './control';
import { hgrpRenderSettings } from './renderSettings';
import { REACTION_COMPONENTS } from '@reaction/ecs/components';
import { HGRP_COMPONENTS } from '@hgrp/components';

// Stage B: the converted HGRP characters render through the HGRP material family — materials
// joined from preset.json by glb material name. The roster, the lazy per-character load and
// the row layout all live in characters.ts; this file is the stage's wiring only.
export const HGRP_CAMERA: CameraConfig = {
  target: [0, -0.2, 0],
  distance: 9,
  elevationDegrees: 8,
  fov: 30,
};

// What the renderer is created with to draw the HGRP materials, and what burns on the stage
export function hgrpRendererExtensions(): RendererExtensions {
  return {
    materialFamilies: [createHGRPMaterialFamily(hgrpRenderSettings)],
    shaderLibraries: [createReactionShaderLibrary()],
  };
}

// `mountUI` mounts the workbench: the entry's to supply, so the published page loads it as a
// chunk of its own that imports the stage and never the other way round
export async function createHGRPStage(
  world: World,
  mountUI: (world: World) => unknown,
  workers: ServicePool<AppServices>,
) {
  // Dark studio backdrop (linear light, pre-tonemap): a bright one washes the picture out and
  // makes the characters' values hard to judge
  sceneSettings.clearColor = [0.06, 0.06, 0.065];
  applyFloorSettings();
  // Character Info is always lit by the page's group of the character's light rig
  hgrpRenderSettings.lights.enabled = true;
  // The calibrated defaults are the Studio look; every other look is a variant of it
  captureStudioLook();

  // The set opens while the workbench mounts and the renderer starts: the page shows its UI
  // first, and says what the stage is still waiting for
  const opened = openStage(workers);
  // Reported by bootApp, which may come to await it only after it failed
  opened.catch(() => undefined);
  void selectHGRPEnvironment(hgrpEnvironment.hdri);
  // The leaves carry what they are made of whether or not the reaction systems are loaded
  world.poolComponents(REACTION_COMPONENTS);
  world.poolComponents(HGRP_COMPONENTS);
  installHGRPWeather(world, opened);
  installHGRPWorldActions(world);
  installHGRPFieldViews(world);
  installHGRPControlCommands(world);

  // The camera keys frame this stage's characters, and a double-click picks one
  installHGRPFocus(world);
  // A showcase turns around its subject: the camera starts locked on whoever is framed
  cameraViews().setLocked(true);
  // The stage's whole UI: roster, transport and the inspector that replaces the debug panel
  await mountUI(world);
  // The URL's scene request and the window.hgrp API an automated client drives the stage with
  const ready = installHGRPAutomation(world, opened);
  // Exports and recordings; a page loaded for a capture holds its time from here
  installCapture(world, ready, new ImageWorkers(workers));

  return { ownsUI: true, opened };
}

// The asset set, and what it brings to the stage: its roster, look, scenes and cutscenes
async function openStage(workers: ServicePool<AppServices>): Promise<void> {
  await resetHGRPStage(workers);
  openDefaultLook();
  await Promise.all([listHGRPScenes(), listHGRPCutscenes()]);
}
