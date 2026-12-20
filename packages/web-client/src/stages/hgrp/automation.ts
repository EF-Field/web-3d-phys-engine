import type { RenderCapture } from '@ecs/systems/rendering/WebGPURenderSystem';
import { applyCapture, captureStill } from '../../capture/session';
import { World } from '@ecs/core/ecs/World';
import { GPUTimingReport, gpuTimingSettings, nextGPUTimings } from '@renderer/frame/gpuTimings';
import { afterPresentedFrames } from '@renderer/frame/presented';
import { taaSettleFrames } from '@renderer/webGPU/renderer/passes/TAAPass';
import { sceneSettings } from '@renderer/webGPU/renderer/sceneSettings';

import { CAMERA_VIEW_PRESETS, cameraViews } from '../../ui/camera/views';
import {
  seekPlayback,
  selectClipForCharacter,
  selectLookPreset,
  selectScenery,
  setAboutOpen,
  setPlaybackPlaying,
  setStageGlobalScale,
} from '../../ui/hgrp/store';
import { setUIHidden } from '../../ui/visibility';
import {
  hgrpClipFor,
  hgrpContent,
  hgrpStage,
  HGRPStageCharacter,
  setHGRPCharacterVisible,
  hgrpOnStage,
} from './characters';
import { sceneEnvironment } from '@renderer/webGPU/renderer/sceneEnvironment';
import { HGRP_HDRIS, HGRPHdriId, hgrpEnvironment, selectHGRPEnvironment } from './environment';
import { enterHGRPControl, exitHGRPControl, previewHGRPSkills } from './control';
import { endHGRPCutscene, hgrpCutscenes, openHGRPCutscene } from './cutscene';
import { focusHGRPCharacter } from './focus';
import { HGRP_LIGHT_PAGES, HGRPLightPage, setHGRPLightPage } from './lightPage';
import { lookPresets } from './lookPresets';
import { HGRPSceneRequest, parseHGRPSceneRequest } from './sceneRequest';
import { HGRP_SCENERY, HGRPSceneryId, hgrpScenery } from './scenery';
import { chooseHGRPClipState, pickHGRPPlayingClip } from '@hgrp/prefabs/animator';
import { ensureHGRPClip } from '@hgrp/prefabs/character';
import { hgrpWeather, hgrpWeatherLoaded } from './weather';
import {
  hgrpEffectsSettled,
  hgrpPlayingClip,
  restartHGRPClipEffects,
} from '@hgrp/prefabs/clipEffects';

// The stage as an automated client sees it: a scene request (sceneRequest.ts) applied in full,
// then a ready signal once the picture it asked for is on screen and stable, so a screenshot
// taken on the signal is reproducible. Two channels carry the signal:
//
//   <html data-hgrp-ready="0|1|error">  (data-hgrp-error holds the message on "error")
//   window.hgrp.ready                   the page URL's request, applied
//   window.hgrp.apply(request)          a later request, resolved once it is on screen
//   window.hgrp.gpuTimings()            GPU milliseconds per pass, averaged over the next
//                                       window of frames (timing stays on afterwards)
//   window.hgrp.logCompute()            the same with each compute job timed on its own, logged
//   window.hgrp.capture(capture)        the picture drawn against a background (the scene,
//                                       transparent or a key colour) as a PNG; the background
//                                       stays set, capture(null) returns to the scene
//
// Requests run one at a time, in call order.

const DEGREES = Math.PI / 180;

// Frames that may still have been in flight when the request finished: a render() started
// before the last change can complete after it, and the orbit camera lands its pose on the next
// logic tick.
const IN_FLIGHT_FRAMES = 4;

function oneOf<T extends string>(kind: string, value: string, valid: readonly T[]): T {
  if (!(valid as readonly string[]).includes(value)) {
    throw new Error(`[hgrp] unknown ${kind} "${value}"; one of: ${valid.join(', ')}`);
  }
  return value as T;
}

function characterNamed(name: string): HGRPStageCharacter {
  const character = hgrpStage.characters.find(
    (entry) => entry.label === name || entry.assetId === name,
  );
  if (!character) {
    oneOf(
      'character',
      name,
      hgrpStage.characters.map((entry) => entry.label),
    );
  }
  return character!;
}

function onStage(): HGRPStageCharacter[] {
  return hgrpStage.characters.filter(hgrpOnStage);
}

async function applyRequest(world: World, request: HGRPSceneRequest): Promise<void> {
  // A request is of the stage, which a cutscene has taken over
  endHGRPCutscene(world);
  if (request.scale !== undefined) setStageGlobalScale(request.scale);
  // A set opens with its own look, which a look the request names then replaces
  if (request.scenery !== undefined) {
    await selectScenery(
      world,
      oneOf<HGRPSceneryId | 'none'>('scenery', request.scenery, ['none', ...sceneryIds()]),
      request.sceneryVariant,
    );
  }
  if (request.look !== undefined) {
    selectLookPreset(
      oneOf(
        'look',
        request.look,
        lookPresets().map((preset) => preset.id),
      ),
    );
  }
  if (request.hdri !== undefined) {
    hgrpEnvironment.hdri = oneOf<HGRPHdriId>(
      'hdri',
      request.hdri,
      HGRP_HDRIS.map((hdri) => hdri.id),
    );
  }
  // Whatever the request did to the environment, the picture waits for its image; a decoded
  // image is cached, so an unchanged one costs nothing
  await selectHGRPEnvironment(hgrpEnvironment.hdri);
  // A look may light with the procedural sky; an HDRI the request names wins over it
  if (request.hdri !== undefined) sceneEnvironment.source = 'hdri';
  if (request.page !== undefined) {
    setHGRPLightPage(oneOf<HGRPLightPage>('page', request.page, HGRP_LIGHT_PAGES), {
      fade: false,
    });
  }
  if (request.weather !== undefined || request.rain !== undefined || request.snow !== undefined) {
    // The wet look needs the rain textures, not only the intensities
    await hgrpWeatherLoaded();
    const weather = hgrpWeather(world);
    if (!weather) throw new Error('[hgrp] the stage has no weather entity');
    if (request.weather !== undefined) {
      weather.preview = request.weather === 'off' ? undefined : request.weather;
    }
    if (request.rain !== undefined) {
      weather.raining = request.rain > 0;
      weather.rainIntensity = request.rain;
    }
    if (request.snow !== undefined) {
      weather.snowing = request.snow > 0;
      weather.snowIntensity = request.snow;
    }
  }
  if (request.clock !== undefined) {
    sceneSettings.shaderClock = request.clock === 'live' ? undefined : request.clock;
  }
  if (request.ui !== undefined) {
    setUIHidden(!request.ui);
    if (!request.ui) setAboutOpen(false, { remember: false });
  }

  if (request.characters !== undefined) {
    const wanted = request.characters.map(characterNamed);
    for (const character of onStage()) {
      if (!wanted.includes(character)) await setHGRPCharacterVisible(world, character, false);
    }
    await Promise.all(wanted.map((character) => setHGRPCharacterVisible(world, character, true)));
    focusHGRPCharacter(wanted[0]?.assetId, false);
  }

  const posed = onStage();
  if (request.clip !== undefined) {
    for (const character of posed) {
      const clip = hgrpClipFor(character, request.clip);
      if (!clip) {
        throw new Error(`[hgrp] ${character.label} has no clip ${JSON.stringify(request.clip)}`);
      }
      // Attached first so a failed fetch surfaces here, not as a log line of the panel action,
      // and so a skill's clip shows its effects from its first frame on
      await ensureHGRPClip(hgrpContent(), character, clip.name);
      await previewHGRPSkills(world, character, clip.name);
      await selectClipForCharacter(character, clip.name);
    }
  }
  if (request.time !== undefined && request.cutscene === undefined) {
    for (const character of posed) {
      // A held frame is the clip on screen at that time, not an entrance handing over to idle
      pickHGRPPlayingClip(character);
      seekPlayback(request.time, character);
      setPlaybackPlaying(false, character);
    }
  }
  if (request.state !== undefined) {
    for (const character of posed) {
      chooseHGRPClipState(character, hgrpPlayingClip(character), request.state);
    }
  }
  if (
    request.clip !== undefined ||
    request.state !== undefined ||
    (request.time !== undefined && request.cutscene === undefined)
  ) {
    // The picture holds the requested clip's effects alone, whatever played before it
    for (const character of posed) restartHGRPClipEffects(character);
  }

  const views = cameraViews();
  if (request.camera) {
    const { azimuth, elevation, distance, target } = request.camera;
    views.setPose(
      { azimuth: azimuth * DEGREES, elevation: elevation * DEGREES, distance, target },
      { animate: false },
    );
  } else if (request.view === 'face') {
    views.face({ animate: false });
  } else if (request.view === 'home') {
    views.focus({ resetAngles: true, animate: false });
  } else if (request.view !== undefined) {
    if (!views.preset(request.view, { animate: false })) {
      oneOf('view', request.view, [
        ...CAMERA_VIEW_PRESETS.map((preset) => preset.id),
        'face',
        'home',
      ]);
    }
  } else if (request.characters !== undefined) {
    // A new cast is framed from the home angles, landed rather than flown to
    views.focus({ resetAngles: true, animate: false });
  }

  if (request.cutscene !== undefined) {
    const ids = hgrpCutscenes.getState().list.map(({ id }) => id);
    await openHGRPCutscene(world, oneOf('cutscene', request.cutscene, ids), {
      holdAt: request.time,
    });
    const { error } = hgrpCutscenes.getState();
    if (error) throw new Error(error);
  }
  if (request.control === 'none') {
    exitHGRPControl(world);
  } else if (request.control !== undefined) {
    const { character, bodyType } = request.control;
    await enterHGRPControl(world, characterNamed(character), bodyType);
  }

  await hgrpEffectsSettled(world, hgrpContent());
  await afterPresentedFrames(IN_FLIGHT_FRAMES + taaSettleFrames());
}

let queue: Promise<void> = Promise.resolve();

function markReady(state: '0' | '1' | 'error', error?: unknown): void {
  const root = document.documentElement;
  root.dataset.hgrpReady = state;
  if (state === 'error') {
    root.dataset.hgrpError = error instanceof Error ? error.message : String(error);
  } else {
    delete root.dataset.hgrpError;
  }
}

function apply(world: World, request: HGRPSceneRequest | (() => HGRPSceneRequest)) {
  const run = queue.then(async () => {
    markReady('0');
    try {
      await applyRequest(world, typeof request === 'function' ? request() : request);
      markReady('1');
    } catch (error) {
      markReady('error', error);
      console.error(error);
      throw error;
    }
  });
  queue = run.catch(() => undefined);
  return run;
}

/** Applies `request` after the requests before it; resolves once its picture is on screen. */
export function requestHGRPScene(world: World, request: HGRPSceneRequest): Promise<void> {
  return apply(world, request);
}

/** What a request can name: the roster with each character's own clips, and the presets. */
function catalog() {
  return {
    characters: hgrpStage.characters.map((character) => ({
      name: character.label,
      onStage: hgrpOnStage(character),
      clips: character.source.clips.filter((clip) => clip.own).map((clip) => clip.name),
    })),
    looks: lookPresets().map((preset) => preset.id),
    views: [...CAMERA_VIEW_PRESETS.map((preset) => preset.id), 'face', 'home'],
    hdris: HGRP_HDRIS.map((hdri) => hdri.id),
    scenery: sceneryIds(),
    pages: [...HGRP_LIGHT_PAGES],
    cutscenes: hgrpCutscenes.getState().list.map(({ id }) => id),
  };
}

export interface HGRPAutomation {
  ready: Promise<void>;
  apply(request: HGRPSceneRequest): Promise<void>;
  parse(search: string): HGRPSceneRequest;
  catalog: typeof catalog;
  gpuTimings(): Promise<GPUTimingReport>;
  logCompute(): Promise<void>;
  capture(capture: RenderCapture | null): Promise<Blob | undefined>;
}

declare global {
  interface Window {
    hgrp?: HGRPAutomation;
  }
}

/**
 * Applies the page URL's request once the renderer presents its first frame (the device and
 * the managers a character load needs exist from then on), and exposes the automation API.
 * Resolves once the request is on screen.
 */
export function installHGRPAutomation(world: World): Promise<void> {
  markReady('0');
  const ready = afterPresentedFrames(1).then(() =>
    apply(world, () => parseHGRPSceneRequest(window.location.search)),
  );
  // The rejection is reported through data-hgrp-ready; a client that never awaits `ready`
  // must not see an unhandled rejection
  ready.catch(() => undefined);
  window.hgrp = {
    ready,
    apply: (request) => apply(world, request),
    parse: parseHGRPSceneRequest,
    catalog,
    gpuTimings: nextGPUTimings,
    logCompute,
    capture: async (capture) => {
      if (!capture) {
        await applyCapture(world, null);
        return undefined;
      }
      const frame = await captureStill(world, capture);
      const { encodePNG } = await import('@renderer/capture/png');
      const png = await encodePNG(frame, capture.background.kind === 'transparent');
      return new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' });
    },
  };
  return ready;
}

async function logCompute(): Promise<void> {
  gpuTimingSettings.computeJobs = true;
  // The window under way, and one for frames encoded before the switch
  await nextGPUTimings();
  await nextGPUTimings();
  const { passes, steps, span, overlap } = await nextGPUTimings();
  gpuTimingSettings.computeJobs = false;
  const jobs = Object.entries(passes)
    .filter(([label]) => label.startsWith('compute:'))
    .sort((a, b) => b[1] - a[1])
    .map(
      ([label, ms]) =>
        `  ${label.padEnd(20)} ${ms.toFixed(2)} ms  ${steps[label].toFixed(2)} steps`,
    );
  console.log(
    [
      `gpu ${span.toFixed(1)} ms, of it ${overlap.toFixed(1)} ms while the frame before still ran`,
      ...jobs,
      `  ${'forward'.padEnd(20)} ${(passes.forward ?? 0).toFixed(2)} ms`,
    ].join('\n'),
  );
}

function sceneryIds(): HGRPSceneryId[] {
  return [
    ...HGRP_SCENERY.map((entry) => entry.id),
    ...hgrpScenery.getState().scenes.map((entry) => entry.id),
  ];
}
