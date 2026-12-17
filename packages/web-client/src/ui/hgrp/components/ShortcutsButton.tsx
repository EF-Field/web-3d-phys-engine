import { IconButton, Tooltip } from '@radix-ui/themes';
import { Keyboard } from 'lucide-react';
import { setShortcutsOpen } from '../store';
import { useMessages } from './messages';

/** The bottom-right corner: the keyboard shortcuts. */
export function ShortcutsButton() {
  const t = useMessages().corner;
  return (
    <div className="hgrp-shortcuts-button hgrp-corner-pill hgrp-glass-panel">
      <Tooltip content={t.shortcuts}>
        <IconButton
          size="1"
          variant="ghost"
          color="gray"
          onClick={() => setShortcutsOpen(true)}
          aria-label={t.shortcutsLabel}
        >
          <Keyboard size={16} />
        </IconButton>
      </Tooltip>
    </div>
  );
}
