import type { HGRPCutsceneRow } from '@hgrp/formats/cutscene';
import { gameText, type Text } from '../i18n/text';

/** Cutscenes listed together: a chapter of the story, the rest of it, or the performances. */
export interface CutsceneGroup {
  // What a fold of it is remembered by
  id: string;
  // Absent for the two groups the data does not name
  name?: Text;
  rows: HGRPCutsceneRow[];
}

export const GACHA_GROUP = 'gacha';
export const UNFILED_GROUP = 'unfiled';

/**
 * The cutscenes in the groups they are listed in: the chapters in the story's order, a chapter's as
 * they come in it and those of no known place after them, what belongs to no chapter, then the performances, in the order of `characters`.
 */
export function cutsceneGroups(
  rows: readonly HGRPCutsceneRow[],
  characters: readonly string[],
): CutsceneGroup[] {
  const chapters = new Map<string, CutsceneGroup & { order: number }>();
  const unfiled: HGRPCutsceneRow[] = [];
  const gacha: HGRPCutsceneRow[] = [];
  for (const row of rows) {
    if (row.kind === 'gacha') gacha.push(row);
    else if (!row.chapter) unfiled.push(row);
    else {
      const { id, order, name } = row.chapter;
      const chapter = chapters.get(id);
      if (chapter) chapter.rows.push(row);
      else chapters.set(id, { id: `chapter:${id}`, order, name: gameText(name), rows: [row] });
    }
  }
  const placeOf = ({ orderInChapter = Infinity }: HGRPCutsceneRow) => orderInChapter;
  for (const { rows: listed } of chapters.values()) {
    listed.sort((a, b) => (placeOf(a) === placeOf(b) ? 0 : placeOf(a) - placeOf(b)));
  }
  const rank = new Map(characters.map((label, index) => [label, index]));
  const rankOf = ({ actors }: HGRPCutsceneRow) => rank.get(actors[0]) ?? characters.length;
  gacha.sort((a, b) => rankOf(a) - rankOf(b));
  return [
    ...[...chapters.values()].sort((a, b) => a.order - b.order),
    { id: UNFILED_GROUP, rows: unfiled },
    { id: GACHA_GROUP, rows: gacha },
  ].filter((group) => group.rows.length > 0);
}
