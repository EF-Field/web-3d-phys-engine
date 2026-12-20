import { installAssetCache } from './app/assetCache';
import { bootApp } from './app/boot';
import { createWuwaStage, WUWA_CAMERA, wuwaRendererExtensions } from './stages/wuwa';
import { mountWuwaWorkbench } from './ui/wuwa/mount';

// The wuwa-only entry (wuwa.html, the published wuwa page): one stage, no stage switch, and none
// of the scene-space debug aids
window.addEventListener('load', () => {
  installAssetCache(import.meta.env.VITE_WUWA_MANIFEST);
  void bootApp({
    stage: (world) => createWuwaStage(world, mountWuwaWorkbench),
    camera: WUWA_CAMERA,
    coordinate: false,
    targetIndicator: false,
    cameraShortcuts: true,
    rendererExtensions: wuwaRendererExtensions(),
  });
});
