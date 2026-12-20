import { Command } from 'cmdk';
import { Search } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { CLIP_CATEGORIES } from '../hgrp/clipCategories';
import { useLocale } from '../hgrp/components/hooks';
import { useMessages } from '../hgrp/components/messages';
import {
  ALL,
  type BrowseCategory,
  type BrowsedClip,
  type ClipEntry,
  UNCATEGORIZED,
  clipEntries,
  countClips,
  groupClips,
  matchClips,
} from './clipGroups';

export type { BrowsedClip } from './clipGroups';

// cmdk mounts every item it is given, so a list longer than this is cut and asks for a
// narrower category or a search instead
const LIST_LIMIT = 400;

export interface ClipBrowserProps<T extends BrowsedClip> {
  clips: readonly T[];
  currentClip: string;
  onSelect(name: string): void;
  placeholder: string;
  // Beside the search: where the clips come from
  source?: ReactNode;
  // Before a clip's label (the folder it comes from)
  prefix?(clip: T): ReactNode;
  // Between a clip's label and its duration
  badges?(clip: T): ReactNode;
  // Lists the bind pose (the empty clip) first
  bindPose?: boolean;
}

/**
 * The clip picker: the clips narrowed by what they are for (clipCategories), then by a search;
 * the list is grouped by the finer kind within each category. The stage narrows the clips by
 * where they come from and says what each row shows beside its label.
 */
export function ClipBrowser<T extends BrowsedClip>({
  clips,
  currentClip,
  onSelect,
  placeholder,
  source,
  prefix,
  badges,
  bindPose,
}: ClipBrowserProps<T>) {
  const t = useMessages().clips;
  const bindPoseLabel = useMessages().transport.bindPose;
  const locale = useLocale();
  const entries = useMemo(() => clipEntries(clips), [clips]);
  const current = entries.find((entry) => entry.clip.name === currentClip);
  const [category, setCategory] = useState<BrowseCategory | typeof ALL>(current?.category ?? ALL);
  const [query, setQuery] = useState('');
  const matched = useMemo(() => matchClips(entries, query), [entries, query]);
  const counts = useMemo(() => countClips(matched), [matched]);
  const groups = useMemo(
    () => groupClips(matched, category, locale, t.uncategorized, LIST_LIMIT),
    [matched, category, locale, t.uncategorized],
  );
  const rail: { id: BrowseCategory; label: string }[] = [
    ...CLIP_CATEGORIES.map(({ id, label }) => ({ id, label: label[locale] })),
    { id: UNCATEGORIZED, label: t.uncategorized },
  ];

  const rows = (items: ClipEntry<T>[]) =>
    items.map(({ clip, label }) => (
      <Command.Item
        key={clip.name}
        value={clip.name}
        title={clip.name}
        className={`hgrp-cmdk-item${currentClip === clip.name ? ' active' : ''}`}
        onSelect={() => onSelect(clip.name)}
      >
        <span className="hgrp-clip-trigger-name">
          {prefix?.(clip)}
          {label}
        </span>
        <span className="hgrp-cmdk-meta">
          {!clip.drivesBody && <span className="hgrp-cmdk-badge">{t.overlay}</span>}
          {badges?.(clip)}
          {clip.duration !== undefined && (
            <span className="hgrp-mono">{clip.duration.toFixed(2)}s</span>
          )}
        </span>
      </Command.Item>
    ));

  return (
    <Command shouldFilter={false} className="hgrp-clip-browser">
      <div className="hgrp-clip-browser-head">
        <div className="hgrp-cmdk-input-wrap">
          <Search size={14} />
          <Command.Input
            value={query}
            onValueChange={setQuery}
            className="hgrp-cmdk-input"
            placeholder={placeholder}
          />
        </div>
        {source}
      </div>

      <div className="hgrp-clip-browser-body">
        <nav className="hgrp-clip-browser-rail" aria-label={t.categories}>
          <button
            type="button"
            className="hgrp-clip-browser-category"
            aria-pressed={category === ALL}
            onClick={() => setCategory(ALL)}
          >
            <span>{t.all}</span>
            <span className="hgrp-mono">{matched.length}</span>
          </button>
          {rail.map(({ id, label }) => {
            const count = counts.get(id) ?? 0;
            if (count === 0 && category !== id) return null;
            return (
              <button
                key={id}
                type="button"
                className="hgrp-clip-browser-category"
                aria-pressed={category === id}
                onClick={() => setCategory(id)}
              >
                <span>{label}</span>
                <span className="hgrp-mono">{count}</span>
              </button>
            );
          })}
        </nav>

        <Command.List className="hgrp-cmdk-list hgrp-clip-browser-list">
          <Command.Empty className="hgrp-cmdk-empty">
            {query ? t.noMatch : t.emptyCategory}
          </Command.Empty>
          {bindPose && !query && category === ALL && (
            <Command.Item
              value="(bind pose)"
              className={`hgrp-cmdk-item${currentClip === '' ? ' active' : ''}`}
              onSelect={() => onSelect('')}
            >
              <span className="hgrp-clip-trigger-name">{bindPoseLabel}</span>
            </Command.Item>
          )}
          {groups.groups.map(([heading, items]) => (
            <Command.Group key={heading} heading={heading}>
              {rows(items)}
            </Command.Group>
          ))}
          {groups.hidden > 0 && <div className="hgrp-cmdk-empty">{t.more(groups.hidden)}</div>}
        </Command.List>
      </div>
    </Command>
  );
}
