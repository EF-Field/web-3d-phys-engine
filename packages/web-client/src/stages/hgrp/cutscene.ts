import { createStore } from 'zustand/vanilla';
import { CutsceneAudio, withSpeech } from '@ecs/audio/CutsceneAudio';
import { masterVolume, onSoundVolumes } from '@ecs/audio/volumes';
import { CutsceneComponent } from '@ecs/components/cutscene/CutsceneComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { endCutscene, playCutscene } from '@ecs/entities/cutscene';
import { shotGrounds, type StandingActor } from '@animation/cutscene/ground';
import type { Cutscene } from '@animation/cutscene/types';
import { posingModelOf } from '@animation/rig';
import { resolveGLTFModel } from '@ecs/systems/animation/skeletonModel';
import { Mesh3DComponent } from '@ecs/components/physics/mesh/Mesh3DComponent';
import type { HGRPCutsceneRow } from '@hgrp/formats/cutscene';
import { hgrpCharacterModel } from '@hgrp/prefabs/character';
import type { HGRPSceneProgress } from '@hgrp/prefabs/scene';
import { loadHGRPCutscene, readHGRPCutscenes } from '@hgrp/prefabs/cutscene';
import { hgrpEmotionName } from '@hgrp/prefabs/emotion';
import { unloadHGRPCharacter } from '@hgrp/prefabs/lifecycle';
import { hgrpVowelCtrls } from '@hgrp/readers/speech';
import { cameraViews } from '../../ui/camera/views';
import { applyFloorSettings, floorSettings } from '../backdrop';
import {
  hgrpContent,
  hgrpOnStage,
  hgrpStage,
  type HGRPStageCharacter,
  loadHGRPStageCharacter,
} from './characters';
import { exitHGRPControl } from './control';
import { type HGRPCutsceneLight, loadHGRPCutsceneLight } from './cutsceneSky';
import { hgrpEnemyEntities } from './enemies';
import { leaveHGRPPreviewEyes } from './previewEyes';
import { hasHGRPCutsceneLevels, type HGRPCutsceneSet, loadHGRPCutsceneSet } from './scenery';

// The set's cutscenes on the stage. One at a time takes the stage over: whoever plays in it is
// loaded if need be, everyone else is out of the picture, and the end gives the stage back as it
// was, the characters and the set it loaded for itself gone again.

/** A cutscene on the stage. */
export interface HGRPCutsceneShown {
  row: HGRPCutsceneRow;
  cutscene: Cutscene;
  playing: boolean;
  speed: number;
  // What the timeline names and the set does not have
  missing: readonly string[];
}

/** How far the cutscene being loaded is: its actors, then the level, then what is left to set up. */
export type HGRPCutsceneLoad =
  | { stage: 'cast'; done: number; total: number }
  | ({ stage: 'level' } & HGRPSceneProgress)
  | { stage: 'setup' };

export interface HGRPCutscenesState {
  list: readonly HGRPCutsceneRow[];
  // The one being loaded, and the one on the stage
  opening: HGRPCutsceneRow | undefined;
  load: HGRPCutsceneLoad | undefined;
  shown: HGRPCutsceneShown | undefined;
  // Why the last one did not open
  error: string;
}

export const hgrpCutscenes = createStore<HGRPCutscenesState>()(() => ({
  list: [],
  opening: undefined,
  load: undefined,
  shown: undefined,
  error: '',
}));

export interface HGRPCutsceneOpenOptions {
  holdAt?: number;
  level?: boolean;
}

const LEVEL_REPORT_MS = 100;

let playing: Entity | undefined;

const clock = () => playing?.tryGetComponent(CutsceneComponent);

/** Reads which cutscenes the open asset set has. */
export async function listHGRPCutscenes(): Promise<void> {
  hgrpCutscenes.setState({ list: await readHGRPCutscenes(hgrpContent().assets) });
}

// One opens after another: a load is not cut short, so the next waits for it and what it built
// is gone by then
let openings: Promise<void> = Promise.resolve();

/**
 * Plays the set's cutscene `id` in place of the one on the stage, or holds it at `holdAt`
 * seconds. Resolves once it is on the stage, or is not going to be: ended or replaced while it
 * loaded, or failed (`error`). With `level` off a story scene plays on the stage as it is: the level
 * it is set in is not fetched.
 */
export function openHGRPCutscene(
  world: World,
  id: string,
  { holdAt, level = true }: HGRPCutsceneOpenOptions = {},
): Promise<void> {
  const row = hgrpCutscenes.getState().list.find((candidate) => candidate.id === id);
  if (!row) throw new Error(`[hgrp] no cutscene ${id} in the asset set`);
  endHGRPCutscene(world);
  // An object of its own, so that the same one asked for twice is two openings
  const opening = { ...row };
  hgrpCutscenes.setState({ opening, load: undefined, error: '' });
  openings = openings.then(async () => {
    if (hgrpCutscenes.getState().opening !== opening) return;
    try {
      await open(world, opening, { holdAt, level });
    } catch (error) {
      console.error(`[hgrp] cutscene ${id}:`, error);
      if (hgrpCutscenes.getState().opening !== opening) return;
      hgrpCutscenes.setState({
        opening: undefined,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
  return openings;
}

async function open(
  world: World,
  row: HGRPCutsceneRow,
  { holdAt, level }: HGRPCutsceneOpenOptions,
): Promise<void> {
  const content = hgrpContent();
  const loaded: HGRPStageCharacter[] = [];
  const cast = new Map<string, HGRPStageCharacter>();
  const audio = new CutsceneAudio();
  // Its voices, music and effects are mixed as they are to stand to each other
  const setVolume = () => {
    for (const bus of ['voice', 'music', 'effect'] as const) audio.setVolume(bus, masterVolume());
  };
  setVolume();
  const unsubscribe = onSoundVolumes(setVolume);
  let set: HGRPCutsceneSet | undefined;
  let light: HGRPCutsceneLight | undefined;
  let release = () => {};
  const isOpening = () => hgrpCutscenes.getState().opening === row;
  const report = (load: HGRPCutsceneLoad) => {
    if (isOpening()) hgrpCutscenes.setState({ load });
  };
  let told = 0;
  const reportLevel = (progress: HGRPSceneProgress) => {
    // It is heard of at every chunk of thousands of files
    const now = performance.now();
    if (progress.done === progress.total) report({ stage: 'setup' });
    else if (now - told >= LEVEL_REPORT_MS) {
      told = now;
      report({ stage: 'level', ...progress });
    }
  };
  const clear = () => {
    light?.remove();
    set?.remove();
    release();
    unsubscribe();
    audio.dispose();
    for (const character of loaded) discard(world, character);
  };
  try {
    const scene = await loadHGRPCutscene(world, content, row.id, {
      onProgress: (done, total) => report({ stage: 'cast', done, total }),
      character: async (asset) => {
        const character = hgrpStage.characters.find(({ label }) => label === asset);
        if (!character) return undefined;
        if (character.loading) {
          await character.loading;
        } else if (!character.entity) {
          loaded.push(character);
          await loadHGRPStageCharacter(world, character);
        }
        cast.set(asset, character);
        return character;
      },
    });
    release = scene.release;
    const { cutscene } = scene;
    report({ stage: 'setup' });
    await audio.load(cutscene, scene.sources);
    const missing = [...scene.missing];
    // What it plays in and under is an extra: without it, it plays on the stage as it is
    const extra = async <T>(name: string, load: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await load();
      } catch (error) {
        console.warn(`[cutscene] ${cutscene.id}: plays without ${name}`, error);
        missing.push(name);
        return undefined;
      }
    };
    const { id, set: setting, setVariant } = cutscene;
    // A performance's room is small and part of it; only a story's level can be left out
    if (setting !== undefined && (row.kind !== 'story' || (level && hasHGRPCutsceneLevels()))) {
      set = await extra(setting, () =>
        loadHGRPCutsceneSet(world, setting, setVariant, reportLevel),
      );
    }
    light = await extra('sky', () => loadHGRPCutsceneLight(id));
    const library = await content.emotions();
    if (!isOpening()) return clear();

    const sources = withSpeech(scene.sources, audio, (id) => {
      const character = cast.get(cutscene.actors.find((actor) => actor.id === id)?.asset ?? '');
      const rig = character && hgrpCharacterModel(character)?.facial;
      if (!rig || !library) return undefined;
      return { rig, vowels: hgrpVowelCtrls(library, hgrpEmotionName(character)) };
    });
    leaveHGRPPreviewEyes(world);
    exitHGRPControl(world);
    // The viewer's camera waits where it is: locked on, it would follow a subject who acts
    const locked = cameraViews().isLocked();
    cameraViews().setLocked(false);
    const acting = new Set(cast.values());
    const { globalScale, groundY } = hgrpStage;
    const { position, yaw } = cutscene.origin;
    // A level's ground goes up and down under its actors: without it the stage's floor is moved to
    // where each shot has it, between the cuts never
    const grounds =
      row.kind === 'story' && !set
        ? shotGrounds(cutscene, scene.sources, standingActors(scene.cast))
        : undefined;
    const { height } = floorSettings;
    const floorAt = (y: number) => {
      floorSettings.height = y;
      applyFloorSettings();
    };
    playing = playCutscene(world, {
      // Its ground is the stage's
      cutscene: {
        ...cutscene,
        origin: {
          position: [position[0], position[1] + groundY / globalScale, position[2]],
          yaw,
        },
      },
      sources,
      cast: scene.cast,
      lights: scene.lights,
      hidden: [
        ...hgrpStage.characters
          .filter((character) => hgrpOnStage(character) && !acting.has(character))
          .map(({ entity }) => entity!),
        ...hgrpEnemyEntities(),
      ],
      unitsPerMetre: globalScale,
      soundtrack: audio,
      playing: holdAt === undefined,
      // Over, it stays on its last frame until it is closed or played again
      hold: true,
      onHold: () => change({ playing: false }),
      onShot: (shot) => {
        const ground = grounds?.get(shot);
        if (ground !== undefined) floorAt(groundY + (position[1] + ground) * globalScale);
      },
      onTime: (time) => light?.show(time),
      onEnd: () => {
        if (grounds) floorAt(height);
        playing = undefined;
        cameraViews().setLocked(locked);
        clear();
        hgrpCutscenes.setState({ shown: undefined });
      },
    });
    set?.show();
    if (holdAt !== undefined) clock()?.seek(holdAt);
    hgrpCutscenes.setState({
      opening: undefined,
      shown: {
        row,
        cutscene,
        playing: holdAt === undefined,
        speed: 1,
        missing,
      },
    });
  } catch (error) {
    clear();
    throw error;
  }
}

// The feet of the set's two-legged skeletons, people and enemies alike
const FOOT = /^Bip001_[LR]_(Foot|Toe0)$/;

function standingActors(cast: ReadonlyMap<string, Entity>): Map<string, StandingActor> {
  const actors = new Map<string, StandingActor>();
  for (const [id, entity] of cast) {
    const model = entity.hasComponent(Mesh3DComponent.componentName)
      ? resolveGLTFModel(entity)
      : undefined;
    if (!model) continue;
    const feet = (posingModelOf(model).nodes ?? []).flatMap(({ name }, k) =>
      name && FOOT.test(name) ? [k] : [],
    );
    if (feet.length > 0) actors.set(id, { model, feet });
  }
  return actors;
}

// Takes a character loaded for a cutscene alone off the world; a load still running is not cut
// short
function discard(world: World, character: HGRPStageCharacter): void {
  if (character.loading) {
    const again = () => discard(world, character);
    void character.loading.then(again, again);
  } else if (!character.visible) {
    unloadHGRPCharacter(world, character);
  }
}

/** Skips the cutscene on the stage, or lets go of the one being loaded. */
export function endHGRPCutscene(world: World): void {
  hgrpCutscenes.setState({ opening: undefined, error: '' });
  if (playing) endCutscene(world, playing);
}

/** Seconds into the cutscene on the stage. */
export function hgrpCutsceneTime(): number {
  return clock()?.time ?? 0;
}

export function seekHGRPCutscene(time: number): void {
  clock()?.seek(time);
}

export function setHGRPCutscenePlaying(on: boolean): void {
  change({ playing: on });
}

export function setHGRPCutsceneSpeed(speed: number): void {
  change({ speed });
}

function change(next: Partial<Pick<HGRPCutsceneShown, 'playing' | 'speed'>>): void {
  const { shown } = hgrpCutscenes.getState();
  const component = clock();
  if (!shown || !component) return;
  Object.assign(component, next);
  hgrpCutscenes.setState({ shown: { ...shown, ...next } });
}
