import { installAssetCache } from './app/assetCache';
import { bootApp } from './app/boot';
import { createWuwaStage, WUWA_CAMERA, wuwaRendererExtensions } from './stages/wuwa';

// The wuwa-only entry (wuwa.html, the published wuwa page): one stage, no stage switch, and none
// of the scene-space debug aids
//
// The workbench is a chunk of its own, asked for at once: it shows before the stage opens
const workbench = import('./ui/wuwa/mount');
// Reported where it is awaited
workbench.catch(() => undefined);

window.addEventListener('load', () => {
  installAssetCache(import.meta.env.VITE_WUWA_MANIFEST);
  void bootApp({
    stage: (world, workers) =>
      createWuwaStage(
        world,
        async (controls) => (await workbench).mountWuwaWorkbench(controls),
        workers,
      ),
    camera: WUWA_CAMERA,
    coordinate: false,
    targetIndicator: false,
    cameraShortcuts: true,
    rendererExtensions: wuwaRendererExtensions(),
  });
});
