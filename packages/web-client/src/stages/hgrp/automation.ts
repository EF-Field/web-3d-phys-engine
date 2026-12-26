import { World } from '@ecs/core/ecs/World';
import { outfitOf } from '@ecs/wardrobe/outfit';
import { GPUTimingReport, gpuTimingSettings, nextGPUTimings } from '@renderer/frame/gpuTimings';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import type { GLTFModel } from '@renderer/assets/GltfModel';

import {
  applyStageSurroundings,
  applyStageView,
  installStageAutomation,
  type StageAutomation,
  type StageCatalog,
  type StageFrameWaiter,
} from '../automation';
import type { PartSubject } from '../bodyPart';
import { oneOf } from '../request';
import {
  notifyInspectorChange,
  seekPlayback,
  selectClipForCharacter,
  selectLookPreset,
  selectScenery,
  setAboutOpen,
  setPlaybackPlaying,
  setStageGlobalScale,
  workbench,
} from '../../ui/hgrp/store';
import { WARDROBE_HEAD_SLOTS } from '../../ui/hgrp/wardrobeNames';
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
import { enterHGRPControl, exitHGRPControl, hgrpControlled, previewHGRPSkills } from './control';
import { endHGRPCutscene, hgrpCutscenes, openHGRPCutscene } from './cutscene';
import { focusedHGRPCharacter, focusHGRPCharacter } from './focus';
import { HGRP_LIGHT_PAGES, HGRPLightPage, setHGRPLightPage } from './lightPage';
import { lookPresets } from './lookPresets';
import { HGRPSceneRequest, parseHGRPSceneRequest } from './sceneRequest';
import { HGRP_SCENERY, HGRPSceneryId, hgrpScenery, openingHGRPScenery } from './scenery';
import { chooseHGRPClipState, pickHGRPPlayingClip } from '@hgrp/prefabs/animator';
import { ensureHGRPClip } from '@hgrp/prefabs/character';
import { leaveHGRPWardrobe, wearHGRPItems } from './wardrobe';
import { hgrpWeather, hgrpWeatherLoaded } from './weather';
import {
  hgrpEffectsSettled,
  hgrpPlayingClip,
  restartHGRPClipEffects,
} from '@hgrp/prefabs/clipEffects';

// This stage's side of the automation every character stage has (../automation.ts): its own
// request vocabulary (sceneRequest.ts) applied. window.hgrp is window.stage with more:
//
//   window.hgrp.gpuTimings()   GPU milliseconds per pass, averaged over the next window of frames
//                              (timing stays on afterwards)
//   window.hgrp.logCompute()   the same with each compute job timed on its own, logged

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

// Whose parts a request frames: the focused character, else the first on stage
function partSubject(): PartSubject | undefined {
  const character = focusedHGRPCharacter() ?? onStage()[0];
  const model =
    character &&
    (assetRegistry.getAssetDescriptor<'gltf'>(character.assetId)?.rawData as GLTFModel | undefined);
  if (!character?.entity || !model) return undefined;
  return {
    entity: character.entity,
    model,
    jointName: ({ side, bone }) => ['Bip001', side, bone].filter(Boolean).join('_'),
  };
}

function onStage(): HGRPStageCharacter[] {
  return hgrpStage.characters.filter(hgrpOnStage);
}

/**
 * Puts on each of `characters` the items of its wardrobe among `items`, and nothing else of it but
 * its own face and hair where none are named;
 * one whose wardrobe has none of them is drawn as the set has it. Resolves once what they wear is
 * loaded and drawn. An item none of them can wear throws.
 */
async function wearItems(
  world: World,
  characters: readonly HGRPStageCharacter[],
  items: readonly string[],
): Promise<void> {
  const wearers = characters.flatMap((character) =>
    character.wardrobe
      ? [{ character, catalog: character.wardrobe.catalog, own: character.wardrobe.own }]
      : [],
  );
  const known = new Set(wearers.flatMap(({ catalog }) => catalog.map(({ id }) => id)));
  for (const item of items) oneOf('wardrobe item', item, [...known]);
  await Promise.all(
    wearers.map(({ character, catalog, own }) => {
      if (!catalog.some(({ id }) => items.includes(id))) {
        return leaveHGRPWardrobe(character, notifyInspectorChange);
      }
      const unnamed = (slot: string) =>
        (WARDROBE_HEAD_SLOTS.includes(slot) ? own[slot] : undefined) ?? '';
      const change = outfitOf(catalog, items, unnamed);
      return wearHGRPItems(world, character, change, notifyInspectorChange);
    }),
  );
}

async function applyRequest(
  world: World,
  request: HGRPSceneRequest,
  waitFrames: StageFrameWaiter,
): Promise<void> {
  // A request is of the stage, which a cutscene has taken over
  endHGRPCutscene(world);
  if (request.scale !== undefined) setStageGlobalScale(request.scale);
  // A set opens with its own look, which a look the request names then replaces
  // It loads beside everything else the request asks for
  let scenery: Promise<void> | undefined;
  if (request.scenery !== undefined) {
    scenery = selectScenery(
      world,
      oneOf<HGRPSceneryId | 'none'>('scenery', request.scenery, ['none', ...sceneryIds()]),
      request.sceneryVariant,
    );
    // Awaited below; a failure before then is not an unhandled one
    scenery.catch(() => undefined);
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
  if (request.lift && (request.control ?? hgrpControlled()) && request.control !== 'none') {
    throw new Error('[hgrp] lift lowers the floor a controlled character walks on');
  }
  // A lift is refused in a set, which hides the floor once it is in
  if (request.lift !== undefined) await scenery;
  applyStageSurroundings(request);
  if (request.ui === false) setAboutOpen(false, { remember: false });

  if (request.characters !== undefined) {
    const wanted = request.characters.map(characterNamed);
    for (const character of onStage()) {
      if (!wanted.includes(character)) await setHGRPCharacterVisible(world, character, false);
    }
    await Promise.all(wanted.map((character) => setHGRPCharacterVisible(world, character, true)));
    focusHGRPCharacter(wanted[0]?.assetId, false);
  }
  await scenery;

  const posed = onStage();
  if (request.wear !== undefined) {
    await wearItems(world, posed, request.wear === 'none' ? [] : request.wear);
  }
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

  await applyStageView(request, partSubject, waitFrames);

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

  await hgrpEffectsSettled(world, hgrpContent(), waitFrames);
}

/** Applies `request` after the requests before it; resolves once its picture is on screen. */
export function requestHGRPScene(request: HGRPSceneRequest): Promise<void> {
  if (!window.hgrp) throw new Error('[hgrp] the stage takes no requests yet');
  return window.hgrp.apply(request);
}

// What a request can name of this stage's own
function catalog() {
  return {
    looks: lookPresets().map((preset) => preset.id),
    hdris: HGRP_HDRIS.map((hdri) => hdri.id),
    scenery: sceneryIds(),
    pages: [...HGRP_LIGHT_PAGES],
    cutscenes: hgrpCutscenes.getState().list.map(({ id }) => id),
  };
}

export interface HGRPAutomation extends StageAutomation<HGRPSceneRequest> {
  catalog(): StageCatalog & ReturnType<typeof catalog>;
  gpuTimings(): Promise<GPUTimingReport>;
  logCompute(): Promise<void>;
}

declare global {
  interface Window {
    hgrp?: HGRPAutomation;
  }
}

/** Puts the page URL's request on screen and exposes the API; resolves once it is there. */
export function installHGRPAutomation(world: World, opened: Promise<void>): Promise<void> {
  const automation = installStageAutomation<HGRPSceneRequest>(world, {
    alias: 'hgrp',
    opened,
    parse: parseHGRPSceneRequest,
    apply: (request, waitFrames) => applyRequest(world, request, waitFrames),
    opening: (request) => ({
      scenery: openingHGRPScenery(workbench.getState().layout.openingScenery),
      ...definedOf(request),
    }),
    characters: () =>
      hgrpStage.characters.map((character) => ({
        name: character.label,
        onStage: hgrpOnStage(character),
        // Known once the character is loaded
        wardrobe: character.wardrobe?.catalog.map((item) => item.id) ?? [],
        clips: character.source.clips.filter((clip) => clip.own).map((clip) => clip.name),
      })),
  });
  window.hgrp = {
    ...automation,
    catalog: () => ({ ...automation.catalog(), ...catalog() }),
    gpuTimings: nextGPUTimings,
    logCompute,
  };
  return automation.ready;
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

// A parsed request names every field, those the URL leaves out as undefined
function definedOf(request: HGRPSceneRequest): HGRPSceneRequest {
  return Object.fromEntries(Object.entries(request).filter(([, value]) => value !== undefined));
}

function sceneryIds(): HGRPSceneryId[] {
  return [
    ...HGRP_SCENERY.map((entry) => entry.id),
    ...hgrpScenery.getState().scenes.map((entry) => entry.id),
  ];
}
