import { nodePaths } from '@animation/rig';
import { readCutscene } from '@animation/cutscene/read';
import type { CutsceneActor } from '@animation/cutscene/types';
import {
  ClipEffectsComponent,
  type ClipEffectTrigger,
} from '@ecs/components/rendering/ClipEffectsComponent';
import { type ByteSource, readJson } from '@renderer/assets/download';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { mat4 } from 'gl-matrix';
import type { HGRPClipSource } from '../assets/sources';
import type { HGRPContent } from '../content';
import {
  HGRP_CUTSCENE_INDEX,
  HGRP_CUTSCENE_INDEX_SCHEMA,
  HGRP_CUTSCENE_ROOT,
  hgrpCutsceneFile,
  type HGRPCutsceneIndex,
} from '../formats/cutscene';
import type { HGRPCharacter } from './character';

// The clips of a character's recruit performance, played by themselves. No state of its Animator
// plays them: which props are there, how they move and which effects go with them is on the
// performance's timeline (`_cutscenes/`), and is read from there.

/**
 * Gives the character the effects `clip` has in its recruit performance, and returns the file that
 * holds the clip with its props; undefined for a clip that is of no performance in the set.
 */
export async function readHGRPRecruitClip(
  content: HGRPContent,
  character: HGRPCharacter,
  model: GLTFModel,
  clip: HGRPClipSource,
): Promise<{ source: ByteSource } | undefined> {
  const { assets } = content;
  if (clip.browse.group !== 'gacha' || !assets.file(HGRP_CUTSCENE_INDEX)) return undefined;
  const { cutscenes } = await assets.json<HGRPCutsceneIndex>(
    HGRP_CUTSCENE_INDEX,
    HGRP_CUTSCENE_INDEX_SCHEMA,
    'hgrp-cook convert --cutscenes-only',
  );
  for (const row of cutscenes) {
    if (row.kind !== 'gacha' || !row.actors.includes(clip.folder)) continue;
    const file = assets.file(`${HGRP_CUTSCENE_ROOT}/${row.file}`);
    if (!file) continue;
    const { actors } = readCutscene(await readJson(file));
    const performer = actors.find(({ asset }) => asset === clip.folder);
    const part = performer?.body.find(
      ({ source }) => source === clip.name || source === `clips/${clip.name}.glb`,
    );
    if (!performer || !part) continue;
    const effects = character.entity?.tryGetComponent(ClipEffectsComponent);
    if (effects && !effects.byClip.has(clip.name)) {
      const from = part.start - (part.in ?? 0);
      const triggers = actors.flatMap((actor) => triggersOf(actor, performer.id, from, model));
      effects.byClip = new Map([...effects.byClip, [clip.name, [{ name: row.id, triggers }]]]);
    }
    return { source: assets.file(hgrpCutsceneFile(row.id, part.source)) ?? clip.source };
  }
  return undefined;
}

// An effect of the performance as the clip that starts `from` seconds into it fires it
function triggersOf(
  { kind, asset, visible, carriedBy }: CutsceneActor,
  performer: string,
  from: number,
  model: GLTFModel,
): ClipEffectTrigger[] {
  if (kind !== 'effect' || (carriedBy && carriedBy.actor !== performer)) return [];
  const root = model.roots![0];
  const node = carriedBy ? nodePaths(model.nodes!, model.roots!).get(carriedBy.node) : root;
  if (node === undefined) throw new Error(`[hgrp] ${asset}: no node ${carriedBy?.node}`);
  // One that stands by itself stands where the performer does, in the model's frame
  const { rotation, translation, scale } = model.nodes![root];
  const standing = mat4.fromRotationTranslationScale(mat4.create(), rotation, translation, scale);
  mat4.invert(standing, standing);
  return (visible ?? []).map((span) => ({
    effect: asset,
    node,
    local: carriedBy ? mat4.create() : standing,
    follow: { rotation: carriedBy?.rotation ?? true, scale: false, offset: [0, 0, 0] },
    stationary: false,
    animatorScale: [1, 1, 1],
    finishOnExit: true,
    finishOnTransition: false,
    span: { start: span.start - from, duration: span.duration, in: span.in ?? 0 },
  }));
}
