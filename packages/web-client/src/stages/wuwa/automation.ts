import type { AnimatedModel } from '@animation/rig';
import type { Entity } from '@ecs/core/ecs/Entity';
import { outfitOf } from '@ecs/wardrobe/outfit';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import {
  applyStageSurroundings,
  applyStageView,
  installStageAutomation,
  type StageFrameWaiter,
} from '../automation';
import type { PartSubject } from '../bodyPart';
import { definedFields, oneOf, parseStageRequest, type StageRequest } from '../request';
import type { WuwaControls, WuwaStageState } from './index';

// This stage's side of the automation every character stage has (../automation.ts).

/** What the automation reads of the stage, which it drives by the stage's own controls. */
export interface WuwaStageView {
  // Settles once the asset set is open
  opened: Promise<void>;
  state(): WuwaStageState;
  character(id: string): { entity: Entity; model: AnimatedModel } | undefined;
}

/** The request a query string makes: the shared vocabulary, `character` as well as `char`. */
export function parseWuwaRequest(search: string): StageRequest {
  const params = new URLSearchParams(search);
  const character = params.get('character');
  if (character !== null && !params.has('char')) params.set('char', character);
  return definedFields(parseStageRequest(params));
}

export function installWuwaAutomation(controls: WuwaControls, stage: WuwaStageView): void {
  installStageAutomation(controls.world, {
    opened: stage.opened,
    parse: parseWuwaRequest,
    apply: (request, waitFrames) => applyRequest(controls, stage, request, waitFrames),
    characters: () => {
      const { characters, onStage, wardrobes, clips } = stage.state();
      return characters.map(({ id }) => ({
        name: id,
        onStage: onStage.includes(id),
        wardrobe: wardrobes[id]?.catalog.map((item) => item.id) ?? [],
        clips: clips[id]?.map((clip) => clip.name) ?? [],
      }));
    },
  });
}

async function applyRequest(
  controls: WuwaControls,
  stage: WuwaStageView,
  request: StageRequest,
  waitFrames: StageFrameWaiter,
): Promise<void> {
  applyStageSurroundings(request);
  if (request.characters !== undefined) {
    const roster = stage.state().characters.map(({ id }) => id);
    const wanted = request.characters.map((id) => oneOf('character', id, roster));
    for (const id of stage.state().onStage) {
      if (!wanted.includes(id)) await controls.setOnStage(id, false);
    }
    await Promise.all(wanted.map((id) => controls.setOnStage(id, true)));
  }
  const { onStage } = stage.state();
  if (request.wear !== undefined) {
    const items = request.wear === 'none' ? [] : request.wear;
    await wearItems(controls, stage, onStage, items);
  }
  if (request.clip !== undefined) {
    for (const id of onStage) {
      await controls.playClip(id, clipNamed(stage.state(), id, request.clip));
      controls.setPlayback(id, { playing: true });
    }
  }
  if (request.time !== undefined) {
    for (const id of onStage) {
      controls.seek(id, request.time);
      controls.setPlayback(id, { playing: false });
    }
  }
  await applyStageView(request, () => partSubject(stage), waitFrames);
}

function clipNamed(state: WuwaStageState, id: string, clip: number | string): string {
  const names = (state.clips[id] ?? []).map((row) => row.name);
  if (typeof clip === 'string') return oneOf(`clip of ${id}`, clip, names);
  const name = names[clip];
  if (name === undefined) throw new Error(`${id} has ${names.length} clips, none at ${clip}`);
  return name;
}

// Each character in the items its wardrobe has among `items`, and nothing else from it
async function wearItems(
  controls: WuwaControls,
  stage: WuwaStageView,
  ids: readonly string[],
  items: readonly string[],
): Promise<void> {
  const { wardrobes } = stage.state();
  const wearers = ids.flatMap((id) => {
    const catalog = wardrobes[id]?.catalog;
    return catalog ? [{ id, catalog }] : [];
  });
  const known = [...new Set(wearers.flatMap(({ catalog }) => catalog.map((item) => item.id)))];
  for (const item of items) oneOf('wardrobe item', item, known);
  await Promise.all(wearers.map(({ id, catalog }) => controls.wear(id, outfitOf(catalog, items))));
}

// Whose parts a request frames: the focused character, else the first on stage
function partSubject(stage: WuwaStageView): PartSubject | undefined {
  const { focused, onStage } = stage.state();
  const character = stage.character(focused || onStage[0]);
  return (
    character && {
      entity: character.entity,
      model: character.model as GLTFModel,
      jointName: ({ side = '', bone }) => `Bip001${side}${bone}`,
    }
  );
}
