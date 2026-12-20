import { DropdownMenu, IconButton, Tooltip } from '@radix-ui/themes';
import { Info, Languages, Sliders } from 'lucide-react';
import type { ReactNode } from 'react';
import { LanguageMenuContent } from '../hgrp/components/LanguageMenu';
import { useMessages } from '../hgrp/components/messages';
import { ToggleIconButton } from '../hgrp/components/ToggleIconButton';

/**
 * The page's own controls in the top-right corner, apart from the tools that act on the scene:
 * the inspector, which opens under it, the language and the about page, and what a stage adds.
 */
export function SiteCorner({
  leading,
  settings,
  inspectorOpen,
  onInspectorOpenChange,
  onAbout,
}: {
  // The stage's mode switch, ahead of everything
  leading?: ReactNode;
  // Beside the inspector: the stage's settings or readings
  settings?: ReactNode;
  inspectorOpen: boolean;
  onInspectorOpenChange(open: boolean): void;
  onAbout(): void;
}) {
  const m = useMessages();
  const t = m.corner;
  return (
    <nav className="hgrp-site-corner hgrp-corner-pill hgrp-glass-panel" aria-label={t.ariaLabel}>
      {leading && (
        <>
          {leading}
          <span className="hgrp-divider-v" />
        </>
      )}
      <Tooltip content={t.inspector}>
        <ToggleIconButton
          size="1"
          pressed={inspectorOpen}
          onClick={() => onInspectorOpenChange(!inspectorOpen)}
          aria-label={t.inspectorLabel}
        >
          <Sliders size={13} />
        </ToggleIconButton>
      </Tooltip>
      {settings}
      <span className="hgrp-divider-v" />
      <DropdownMenu.Root>
        <Tooltip content={m.common.language}>
          <DropdownMenu.Trigger>
            <IconButton size="1" variant="ghost" color="gray" aria-label={m.common.language}>
              <Languages size={13} />
            </IconButton>
          </DropdownMenu.Trigger>
        </Tooltip>
        <LanguageMenuContent />
      </DropdownMenu.Root>
      <Tooltip content={t.about}>
        <IconButton
          size="1"
          variant="ghost"
          color="gray"
          onClick={onAbout}
          aria-label={t.aboutLabel}
        >
          <Info size={13} />
        </IconButton>
      </Tooltip>
    </nav>
  );
}
