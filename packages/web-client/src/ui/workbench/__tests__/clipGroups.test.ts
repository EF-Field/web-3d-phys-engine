import { describe, expect, it } from 'vitest';
import {
  ALL,
  type BrowsedClip,
  UNCATEGORIZED,
  clipEntries,
  countClips,
  groupClips,
  matchClips,
} from '../clipGroups';

const clip = (name: string, browse?: BrowsedClip['browse']): BrowsedClip => ({
  name,
  duration: 1,
  drivesBody: true,
  browse,
});

const MIXED: BrowsedClip[] = [
  clip('Stand1'),
  clip('Ui_Chip_Loop'),
  clip('Run', { category: 'movement', group: 'run', label: 'Run' }),
  clip('Attack01', { category: 'battle', group: 'attacks', label: 'Attack 1' }),
  clip('Layer', { category: 'unlisted', group: 'other', label: 'Layer' }),
  clip('Twin', { category: 'info', group: 'relax', label: 'Twin', twin: true }),
];

const names = (groups: ReturnType<typeof groupClips>['groups']) =>
  groups.flatMap(([, items]) => items.map((entry) => entry.clip.name));

describe('clip groups', () => {
  it('lists every clip without browse under its own category, after the others', () => {
    const entries = clipEntries(MIXED);
    expect(entries.map((entry) => entry.clip.name).sort()).toEqual(
      ['Attack01', 'Run', 'Stand1', 'Ui_Chip_Loop'].sort(),
    );
    const { groups } = groupClips(entries, ALL, 'en', 'Uncategorized', 400);
    expect(groups.map(([heading]) => heading)).toEqual([
      'Battle · Attacks',
      'Movement · Run',
      'Uncategorized',
    ]);
    expect(names(groups)).toEqual(['Attack01', 'Run', 'Stand1', 'Ui_Chip_Loop']);
  });

  it('drops no row whichever category is picked', () => {
    const entries = clipEntries(MIXED);
    const counts = countClips(entries);
    expect(counts.get(UNCATEGORIZED)).toBe(2);
    let total = 0;
    for (const [category, count] of counts) {
      const { groups } = groupClips(entries, category, 'zh', '未分类', 400);
      expect(names(groups)).toHaveLength(count);
      total += count;
    }
    expect(total).toBe(entries.length);
  });

  it('copes with a set that has no browse at all', () => {
    const entries = clipEntries([clip('B'), clip('A')]);
    const { groups } = groupClips(entries, UNCATEGORIZED, 'en', 'Uncategorized', 400);
    expect(groups).toHaveLength(1);
    expect(names(groups)).toEqual(['A', 'B']);
    expect(matchClips(entries, 'a').map((entry) => entry.clip.name)).toEqual(['A']);
  });
});
