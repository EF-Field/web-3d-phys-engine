import type { FacialSampler } from '@animation/facial/facial';
import { mmdFacialSampler } from '@animation/mmd/face';
import { readVmd, VMD_FRAME_RATE } from '@animation/mmd/vmd';
import type { HGRPContent } from '../content';
import { hgrpMmdFaceTable, type HGRPMmdFacePart } from '../readers/mmdFace';
import { hgrpCharacterModel, type HGRPCharacter } from './character';
import { hgrpEmotionName } from './emotion';

/**
 * One part of a motion file's expressions on the character's face rig, as the game's own faces
 * draw them (the emotion library); undefined when the file keys none of the part's expressions.
 * The mouth speaks in the phoneme family of the emotion the face rests in now. Throws when the
 * character has no face rig or the set no emotion library.
 */
export async function hgrpMmdFace(
  content: HGRPContent,
  character: HGRPCharacter,
  vmd: ArrayBuffer,
  part: HGRPMmdFacePart,
): Promise<{ sample: FacialSampler; duration: number } | undefined> {
  const rig = hgrpCharacterModel(character)?.facial;
  if (!rig) throw new Error(`${character.assetId}: no face rig`);
  const library = await content.emotions();
  if (!library) throw new Error('[hgrp] the asset set has no emotion library');
  const table = hgrpMmdFaceTable(library, rig, hgrpEmotionName(character), part);
  const { morphs } = await readVmd(vmd);
  const sample = mmdFacialSampler(morphs, table, rig);
  if (!sample) return undefined;
  let last = 0;
  for (const [name, track] of morphs) {
    if (table.has(name)) last = Math.max(last, track.frames[track.frames.length - 1]);
  }
  return { sample, duration: last / VMD_FRAME_RATE };
}
