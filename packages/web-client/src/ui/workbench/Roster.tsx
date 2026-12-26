import { Badge, Button, IconButton, Switch, TextField, Tooltip } from '@radix-ui/themes';
import { ChevronLeft, Loader2, Search, Users } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useMessages } from '../hgrp/components/messages';
import { useBooting } from './LoadProgress';

/** One row of the roster: a character of the set, on stage or not. */
export interface RosterEntry {
  id: string;
  name: string;
  // The hover text of the name
  title: string;
  // Shown after the name, where names alone do not tell rows apart
  code?: string;
  // What the filter matches against
  search: readonly string[];
  onStage: boolean;
  focused: boolean;
  loading: boolean;
  // Before the name (a portrait)
  leading?: ReactNode;
  // Between the name and the switch (a weapon toggle, a load bar)
  trailing?: ReactNode;
}

export interface RosterPanelProps {
  entries: readonly RosterEntry[];
  open: boolean;
  onOpenChange(open: boolean): void;
  // A press on the name: on stage if it is not, and focused
  onShow(id: string): void;
  onToggle(id: string, onStage: boolean): void;
  // In place of the title and count (tabs over several lists)
  header?: ReactNode;
  // Beside the expand button while folded
  collapsedExtra?: ReactNode;
  // In place of the character list, given the filter text
  list?: (query: string) => ReactNode;
  placeholder?: string;
}

/** In place of the rows while the asset set they come from is still opening. */
export function RosterOpening({ entries }: { entries: readonly unknown[] }) {
  const booting = useBooting();
  const t = useMessages().roster;
  if (!booting || entries.length > 0) return null;
  return (
    <div className="hgrp-roster-opening">
      <Loader2 size={12} className="hgrp-spin" /> {t.opening}
    </div>
  );
}

/**
 * The character roster down the left edge: a filter, one row per character with a switch that
 * puts it on stage, folded to a pill showing how many are on. The stage supplies the rows and
 * what the presses do.
 */
export function RosterPanel({
  entries,
  open,
  onOpenChange,
  onShow,
  onToggle,
  header,
  collapsedExtra,
  list,
  placeholder,
}: RosterPanelProps) {
  const [query, setQuery] = useState('');
  const t = useMessages().roster;
  const count = `${entries.filter((entry) => entry.onStage).length}/${entries.length}`;

  if (!open) {
    return (
      <aside className="hgrp-roster">
        <div className="hgrp-roster-collapsed hgrp-corner-pill hgrp-glass-panel">
          <Tooltip content={t.expand}>
            <Button size="1" variant="ghost" color="gray" onClick={() => onOpenChange(true)}>
              <Users size={13} />
              <span className="hgrp-mono">{count}</span>
            </Button>
          </Tooltip>
          {collapsedExtra}
        </div>
      </aside>
    );
  }

  const normalized = query.trim().toLowerCase();
  const filtered = normalized
    ? entries.filter((entry) =>
        entry.search.some((text) => text.toLowerCase().includes(normalized)),
      )
    : entries;

  return (
    <aside className="hgrp-roster" aria-label={t.ariaLabel}>
      <div className="hgrp-roster-card hgrp-glass-panel">
        <div className="hgrp-panel-header">
          {header ?? (
            <span className="hgrp-panel-title">
              <Users size={14} />
              <span>{t.title}</span>
              <Badge size="1" color="gray" variant="soft">
                {count}
              </Badge>
            </span>
          )}
          <IconButton
            size="1"
            variant="ghost"
            color="gray"
            onClick={() => onOpenChange(false)}
            aria-label={t.collapse}
          >
            <ChevronLeft size={14} />
          </IconButton>
        </div>

        <div style={{ padding: '8px 8px 2px' }}>
          <TextField.Root
            size="1"
            placeholder={placeholder ?? t.filter}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          >
            <TextField.Slot>
              <Search size={12} />
            </TextField.Slot>
          </TextField.Root>
        </div>

        {list ? (
          list(query)
        ) : (
          <div className="hgrp-roster-list">
            <RosterOpening entries={entries} />
            {filtered.map((entry) => {
              const cls = [
                'hgrp-roster-item',
                entry.onStage ? 'on-stage' : '',
                entry.focused ? 'focused' : '',
              ]
                .filter(Boolean)
                .join(' ');
              return (
                <div key={entry.id} className={cls}>
                  <button
                    type="button"
                    className="hgrp-roster-focus-btn"
                    onClick={() => onShow(entry.id)}
                    title={`${entry.title} · ${entry.onStage ? t.focus : t.loadAndFocus}`}
                  >
                    {entry.loading ? (
                      <Loader2 size={12} className="hgrp-spin" />
                    ) : (
                      <span className="hgrp-status-dot" />
                    )}
                    {entry.leading}
                    <span className="hgrp-roster-name">{entry.name}</span>
                    {entry.code && <span className="hgrp-roster-code">{entry.code}</span>}
                  </button>
                  {entry.trailing}
                  <Switch
                    size="1"
                    checked={entry.onStage}
                    disabled={entry.loading}
                    onCheckedChange={(checked) => onToggle(entry.id, checked)}
                    aria-label={t.showOnStage(entry.name)}
                  />
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
