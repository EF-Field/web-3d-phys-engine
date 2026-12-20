import { IconButton, Tabs } from '@radix-ui/themes';
import { Sliders, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useMessages } from '../hgrp/components/messages';

export interface InspectorTab<Id extends string> {
  id: Id;
  label: string;
  // Called for the open tab alone
  render(): ReactNode;
}

/** The inspector down the right edge: a stage's tabs, one of them open. */
export function Inspector<Id extends string>({
  tabs,
  active,
  onActiveChange,
  onClose,
}: {
  tabs: readonly InspectorTab<Id>[];
  active: Id;
  onActiveChange(id: Id): void;
  onClose(): void;
}) {
  const t = useMessages().inspector;
  return (
    <aside className="hgrp-inspector hgrp-glass-panel" aria-label={t.ariaLabel}>
      <div className="hgrp-panel-header">
        <span className="hgrp-panel-title">
          <Sliders size={14} />
          <span>{t.title}</span>
        </span>
        <IconButton size="1" variant="ghost" color="gray" onClick={onClose} aria-label={t.close}>
          <X size={14} />
        </IconButton>
      </div>
      <Tabs.Root
        className="hgrp-inspector-tabs"
        value={active}
        onValueChange={(value) => onActiveChange(value as Id)}
      >
        <Tabs.List size="1" className="hgrp-inspector-tablist">
          {tabs.map(({ id, label }) => (
            <Tabs.Trigger key={id} value={id}>
              {label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <div className="hgrp-inspector-scroll" key={active}>
          {tabs.find(({ id }) => id === active)?.render()}
        </div>
      </Tabs.Root>
    </aside>
  );
}
