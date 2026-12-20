import type { HGRPClipBrowse } from '@hgrp/formats/clips';
import { CLIP_CATEGORIES, type ClipCategoryId, clipCategory } from '../hgrp/clipCategories';
import type { Locale, Text } from '../i18n/text';

// A clip whose index says nothing of what it is for
export const UNCATEGORIZED = 'uncategorized';
export const ALL = 'all';

export type BrowseCategory = ClipCategoryId | typeof UNCATEGORIZED;

/** A clip as the browser lists it. */
export interface BrowsedClip {
  name: string;
  duration?: number;
  drivesBody: boolean;
  browse?: HGRPClipBrowse;
}

export interface ClipEntry<T> {
  clip: T;
  category: BrowseCategory;
  // The finer kind within the category; none for an uncategorized clip
  group?: Text;
  // What tells the clip apart in its group
  label: string;
  // Lowercased label, group and category in every language: what the search matches against
  key: string;
}

export function categoryLabel(id: ClipCategoryId): Text {
  return CLIP_CATEGORIES.find((category) => category.id === id)!.label;
}

// Uncategorized clips come after every category
const CATEGORY_ORDER = new Map<BrowseCategory, number>([
  ...CLIP_CATEGORIES.map((category, index) => [category.id, index] as const),
  [UNCATEGORIZED, CLIP_CATEGORIES.length],
]);

/** The clips the browser lists: twins and clips never played alone are left out. */
export function clipEntries<T extends BrowsedClip>(clips: readonly T[]): ClipEntry<T>[] {
  return clips
    .filter((clip) => !clip.browse?.twin && clip.browse?.category !== 'unlisted')
    .map((clip) => {
      if (!clip.browse) {
        return {
          clip,
          category: UNCATEGORIZED,
          label: clip.name,
          key: clip.name.toLowerCase(),
        };
      }
      const kind = clipCategory(clip.browse);
      const label = categoryLabel(kind.category);
      return {
        clip,
        category: kind.category,
        group: kind.group,
        label: kind.label,
        key: [kind.label, kind.group.en, kind.group.zh, label.en, label.zh].join(' ').toLowerCase(),
      };
    });
}

/** The entries every term of the search is found in. */
export function matchClips<T>(entries: readonly ClipEntry<T>[], query: string): ClipEntry<T>[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  return terms.length === 0
    ? [...entries]
    : entries.filter((entry) => terms.every((term) => entry.key.includes(term)));
}

/** How many of the entries each category holds. */
export function countClips<T>(entries: readonly ClipEntry<T>[]): Map<BrowseCategory, number> {
  const counts = new Map<BrowseCategory, number>();
  for (const { category } of entries) counts.set(category, (counts.get(category) ?? 0) + 1);
  return counts;
}

/**
 * The entries of a category (or all of them) in list order, cut at `limit`, under their
 * headings: the group, with its category when every category is listed.
 */
export function groupClips<T extends BrowsedClip>(
  entries: readonly ClipEntry<T>[],
  category: BrowseCategory | typeof ALL,
  locale: Locale,
  uncategorized: string,
  limit: number,
): { groups: [string, ClipEntry<T>[]][]; hidden: number } {
  const listed = entries
    .filter((entry) => category === ALL || entry.category === category)
    .sort(
      (a, b) =>
        CATEGORY_ORDER.get(a.category)! - CATEGORY_ORDER.get(b.category)! ||
        (a.group?.en ?? '').localeCompare(b.group?.en ?? '') ||
        a.clip.name.localeCompare(b.clip.name),
    );
  const shown = listed.slice(0, limit);
  const byGroup = new Map<string, ClipEntry<T>[]>();
  for (const entry of shown) {
    const heading =
      entry.category === UNCATEGORIZED || !entry.group
        ? uncategorized
        : category === ALL
          ? `${categoryLabel(entry.category)[locale]} · ${entry.group[locale]}`
          : entry.group[locale];
    const list = byGroup.get(heading);
    if (list) list.push(entry);
    else byGroup.set(heading, [entry]);
  }
  return { groups: [...byGroup], hidden: listed.length - shown.length };
}
