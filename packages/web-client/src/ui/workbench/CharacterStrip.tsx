import { Loader2 } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useMessages } from '../hgrp/components/messages';
import { Portrait } from '../hgrp/components/Portrait';
import type { Portrait as PortraitImage } from './types';

/** One character of the strip: on stage, or on its way there. */
export interface CharacterStripEntry {
  id: string;
  name: string;
  // The hover text
  title: string;
  portrait: PortraitImage | undefined;
  loading: boolean;
}

/**
 * The characters on stage as a row of head cards, those still loading among them, with the
 * current one ringed and named. The stage supplies the rows and what a press does.
 */
export function CharacterStrip({
  entries,
  currentId,
  onSelect,
}: {
  entries: readonly CharacterStripEntry[];
  currentId: string | undefined;
  onSelect(id: string): void;
}) {
  const current = useRef<HTMLButtonElement>(null);
  const t = useMessages().topBar;

  useEffect(() => {
    current.current?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [currentId]);

  if (entries.length === 0) return null;
  return (
    <div className="hgrp-character-strip" role="group" aria-label={t.onStage}>
      {entries.map(({ id, name, title, portrait, loading }) => {
        const isCurrent = id === currentId;
        return (
          <button
            key={id}
            ref={isCurrent ? current : undefined}
            type="button"
            className={`hgrp-character-strip-item${isCurrent ? ' current' : ''}`}
            disabled={loading}
            onClick={() => onSelect(id)}
            title={title}
            aria-label={name}
            aria-pressed={isCurrent}
          >
            <Portrait
              portrait={portrait}
              className="hgrp-character-strip-portrait"
              fallback={name.slice(0, 1).toUpperCase()}
            />
            {loading && (
              <span className="hgrp-character-strip-loading">
                <Loader2 size={16} className="hgrp-spin" />
              </span>
            )}
            {isCurrent && <span className="hgrp-character-strip-name">{name}</span>}
          </button>
        );
      })}
    </div>
  );
}
