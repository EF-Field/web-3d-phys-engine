import { Select, Tooltip } from '@radix-ui/themes';
import { Compass } from 'lucide-react';
import type { ReactNode } from 'react';
import { CAMERA_VIEW_PRESETS } from '../camera/views';
import { useText } from '../hgrp/components/hooks';
import { useMessages } from '../hgrp/components/messages';

/** A preset menu of the top line, its icon saying what the presets are of. */
export function PresetSelect({
  icon,
  label,
  value,
  placeholder,
  options,
  onSelect,
}: {
  icon: ReactNode;
  label: string;
  // Empty where the presets are one-off actions, none of them in force
  value: string;
  placeholder?: string;
  options: readonly { id: string; label: string }[];
  onSelect(id: string): void;
}) {
  return (
    <div className="hgrp-topbar-group">
      <Tooltip content={label}>
        <span className="hgrp-select-prefix">{icon}</span>
      </Tooltip>
      <Select.Root size="1" value={value} onValueChange={onSelect}>
        <Select.Trigger variant="ghost" placeholder={placeholder} aria-label={label} />
        <Select.Content position="popper">
          {options.map((option) => (
            <Select.Item key={option.id} value={option.id}>
              {option.label}
            </Select.Item>
          ))}
        </Select.Content>
      </Select.Root>
    </div>
  );
}

/** The camera angle presets: a pick turns the camera and leaves nothing selected. */
export function ViewPresetSelect({ onSelect }: { onSelect(id: string): void }) {
  const t = useMessages().topBar;
  const tx = useText();
  return (
    <PresetSelect
      icon={<Compass size={13} />}
      label={t.viewPreset}
      value=""
      placeholder={t.viewPlaceholder}
      options={CAMERA_VIEW_PRESETS.map((view) => ({
        id: view.id,
        label: view.key ? `${tx(view.label)} (${view.key})` : tx(view.label),
      }))}
      onSelect={onSelect}
    />
  );
}
