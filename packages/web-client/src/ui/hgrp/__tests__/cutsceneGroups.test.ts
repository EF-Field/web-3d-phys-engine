import { describe, expect, it } from 'vitest';
import type { HGRPCutsceneRow } from '@hgrp/formats/cutscene';
import { cutsceneGroups } from '../cutsceneGroups';

const row = (id: string, patch: Partial<HGRPCutsceneRow>): HGRPCutsceneRow => ({
  id,
  name: id,
  kind: 'story',
  duration: 1,
  actors: [],
  file: '',
  ...patch,
});
const chapter = (id: string, order: number) => ({ id, order, name: { en: id, cn: id } });

describe('cutsceneGroups', () => {
  it('lists the chapters in order, the unfiled, then the performances by character', () => {
    const groups = cutsceneGroups(
      [
        row('new', { kind: 'gacha', actors: ['new'] }),
        row('e2', { chapter: chapter('two', 2) }),
        row('loose', {}),
        row('e1c', { chapter: chapter('one', 1) }),
        row('e1b', { chapter: chapter('one', 1), orderInChapter: 10 }),
        row('old', { kind: 'gacha', actors: ['old'] }),
        row('e1a', { chapter: chapter('one', 1), orderInChapter: 2 }),
      ],
      ['old', 'new'],
    );
    expect(groups.map(({ id, rows }) => [id, rows.map((each) => each.id)])).toEqual([
      ['chapter:one', ['e1a', 'e1b', 'e1c']],
      ['chapter:two', ['e2']],
      ['unfiled', ['loose']],
      ['gacha', ['old', 'new']],
    ]);
  });

  it('has no group without a cutscene', () => {
    expect(cutsceneGroups([], [])).toEqual([]);
  });
});
