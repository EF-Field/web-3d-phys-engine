import { type HGRPLoadedSky, loadHGRPCutsceneSky } from '@hgrp/prefabs/cutsceneSky';
import { autoExposure, sceneExposure } from '@renderer/webGPU/renderer/autoExposure';
import { sceneEnvironment } from '@renderer/webGPU/renderer/sceneEnvironment';
import { sceneSettings } from '@renderer/webGPU/renderer/sceneSettings';

import { hgrpContent } from './characters';
import { hgrpEnvironment, setHGRPSky } from './environment';

/** A cutscene's own suns and skies standing by, whatever set it plays in. */
export interface HGRPCutsceneLight {
  /**
   * Lights the stage by the one of `time`; they are seen where the set is open to the sky. The
   * cutscene's lamps are exposed with them.
   */
  show(time: number): void;
  /** Puts the stage's own light back, but for what was changed since. */
  remove(): void;
}

/** Loads the suns and skies the cutscene `id` brings; undefined for one without. */
export async function loadHGRPCutsceneLight(id: string): Promise<HGRPCutsceneLight | undefined> {
  const skies = await loadHGRPCutsceneSky(hgrpContent().assets, id);
  if (!skies) return undefined;
  let shown: HGRPLoadedSky | undefined;
  let lit: Lit | undefined;
  return {
    show(time) {
      const sky = skies.filter(({ start }) => start <= time).at(-1) ?? skies[0];
      if (sky !== shown) {
        lit?.giveBack();
        lit = lightBy(sky);
        shown = sky;
      }
      lit?.frame();
    },
    remove() {
      lit?.giveBack();
      lit = undefined;
      shown = undefined;
    },
  };
}

interface Lit {
  // Keeps up with the exposure, which a meter moves from frame to frame
  frame(): void;
  giveBack(): void;
}

function lightBy({ exposure, metered, sun, ambient, image }: HGRPLoadedSky): Lit {
  const base = sceneSettings.exposure;
  const backdrop = sceneSettings.clearColor;
  const undo = [
    override(sceneSettings, {
      exposure,
      lightDirection: [...sun.direction],
      lightColor: [...sun.color],
      lightIntensity: sun.intensity,
      ambientIntensity: ambient,
    }),
    override(autoExposure, { settings: metered }),
    override(sceneEnvironment, { source: 'hdri', hdri: image, yaw: 0 }),
  ];
  const { sky: look } = hgrpEnvironment;
  setHGRPSky({ sky: true });
  let shownBackdrop: [number, number, number] | undefined;
  return {
    // The backdrop is no part of the cutscene: it stays as bright as it was
    frame() {
      const level = base / sceneExposure();
      if (sceneSettings.clearColor !== shownBackdrop && sceneSettings.clearColor !== backdrop)
        return;
      shownBackdrop = backdrop.map((c) => c * level) as [number, number, number];
      sceneSettings.clearColor = shownBackdrop;
    },
    giveBack() {
      for (const back of undo) back();
      if (sceneSettings.clearColor === shownBackdrop) sceneSettings.clearColor = backdrop;
      setHGRPSky({ sky: look });
    },
  };
}

// Sets fields of a shared settings object; what it returns puts back those still as set
function override<T extends object>(settings: T, change: Partial<T>): () => void {
  const keys = Object.keys(change) as (keyof T)[];
  const before = keys.map((key) => settings[key]);
  Object.assign(settings, change);
  return () => {
    keys.forEach((key, k) => {
      if (settings[key] === change[key]) settings[key] = before[k];
    });
  };
}
