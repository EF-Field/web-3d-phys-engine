import { installAssetCache } from './app/assetCache';
import { bootApp } from './app/boot';
import { createHGRPStage, HGRP_CAMERA, hgrpRendererExtensions } from './stages/hgrp';

// The HGRP-only entry (hgrp.html, the published page): one stage, no stage switch, and none
// of the scene-space debug aids
//
// The workbench is a chunk of its own, asked for at once: it shows before the stage opens
const workbench = import('./ui/hgrp/mount');
// Reported where it is awaited
workbench.catch(() => undefined);

window.addEventListener('load', () => {
  installAssetCache(import.meta.env.VITE_HGRP_MANIFEST);
  void bootApp({
    stage: (world, workers) =>
      createHGRPStage(world, async (on) => (await workbench).mountHGRPWorkbench(on), workers),
    camera: HGRP_CAMERA,
    coordinate: false,
    targetIndicator: false,
    cameraShortcuts: true,
    rendererExtensions: hgrpRendererExtensions(),
  });
});
