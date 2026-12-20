import { Badge, Button, TextField } from '@radix-ui/themes';
import { Download, RotateCcw, Save, Search, Upload } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import {
  LazyAccordion,
  type SectionDefinition,
  SliderField,
  SwitchField,
  Vec3Field,
} from '../hgrp/components/ControlFields';
import { useMessages } from '../hgrp/components/messages';

// The pieces of an inspector's character tab, the same in every workbench: which character the
// camera keys act on, where a character stands, the buttons that keep what was tuned, the list
// of its materials and the parts it can show or hide. Each takes its values and callbacks from
// the stage's binding and reads no store.

/** The character the camera keys act on, above the character sections. */
export function SubjectBadge({ name }: { name: string }) {
  const t = useMessages().character;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <span className="hgrp-field-label-muted">{t.activeSubject}</span>
      <Badge size="1" color="amber" variant="soft">
        {name}
      </Badge>
    </div>
  );
}

/** Where a character stands, relative to its slot on stage. */
export interface Placement {
  // Metres
  offset: readonly [number, number, number];
  // Degrees about x, y, z
  rotation: readonly [number, number, number];
  scale: number;
}

interface PlacementFieldsProps {
  placement: Placement;
  onChange(change: Partial<Placement>): void;
  onReset(): void;
  // Above the placement (the weapon a character holds)
  children?: ReactNode;
}

export function PlacementFields({ placement, onChange, onReset, children }: PlacementFieldsProps) {
  const t = useMessages().character;
  return (
    <div className="hgrp-field-list">
      {children}
      <Vec3Field
        label={t.offset}
        value={[...placement.offset]}
        step={0.05}
        onChange={(offset) => onChange({ offset })}
      />
      <Vec3Field
        label={t.rotation}
        value={[...placement.rotation]}
        min={-180}
        max={180}
        step={1}
        onChange={(rotation) => onChange({ rotation })}
      />
      <SliderField
        label={t.scale}
        value={placement.scale}
        min={0.1}
        max={10}
        step={0.05}
        onChange={(scale) => onChange({ scale })}
      />
      <div className="hgrp-action-grid">
        <Button size="1" variant="soft" color="gray" onClick={onReset}>
          <RotateCcw size={12} />
          {t.resetPlacement}
        </Button>
      </div>
    </div>
  );
}

interface OverrideActionsProps {
  onSave(): void;
  onExport(): void;
  onImport(): void;
  onReset(): void;
}

/** Keeps a character's tuned materials: in the browser, in a file, or back to the cooked ones. */
export function OverrideActions({ onSave, onExport, onImport, onReset }: OverrideActionsProps) {
  const m = useMessages();
  return (
    <div className="hgrp-action-grid">
      <Button size="1" variant="soft" onClick={onSave}>
        <Save size={12} />
        {m.common.save}
      </Button>
      <Button size="1" variant="soft" color="gray" onClick={onExport}>
        <Download size={12} />
        {m.common.export}
      </Button>
      <Button size="1" variant="soft" color="gray" onClick={onImport}>
        <Upload size={12} />
        {m.common.import}
      </Button>
      <Button size="1" variant="soft" color="red" onClick={onReset}>
        <RotateCcw size={12} />
        {m.common.reset}
      </Button>
    </div>
  );
}

/** A material of the list: its section, and the name the filter matches. */
export interface MaterialSection extends SectionDefinition {
  name: string;
}

/** A character's materials, each a section of its own, under a filter by name. */
export function MaterialList({ materials }: { materials: readonly MaterialSection[] }) {
  const t = useMessages().character;
  const [filter, setFilter] = useState('');
  const needle = filter.trim().toLowerCase();
  const shown = needle
    ? materials.filter((material) => material.name.toLowerCase().includes(needle))
    : materials;
  return (
    <>
      <TextField.Root
        size="1"
        placeholder={t.filterMaterials}
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
      >
        <TextField.Slot>
          <Search size={12} />
        </TextField.Slot>
      </TextField.Root>
      <LazyAccordion sections={shown} />
    </>
  );
}

/** A piece of a character the user shows or hides: a part of its body, a thing it carries. */
export interface CharacterPart {
  id: string;
  label: string;
  visible: boolean;
  // Shown but not switchable (a part the character cannot do without, a load not yet done)
  locked?: boolean;
}

/** The parts of a character in groups (its own parts, its attachments), each with a switch. */
export interface CharacterPartGroup {
  id: string;
  title: string;
  parts: readonly CharacterPart[];
}

interface PartTogglesProps {
  groups: readonly CharacterPartGroup[];
  onToggle(group: string, part: string, visible: boolean): void;
}

export function PartToggles({ groups, onToggle }: PartTogglesProps) {
  return (
    <div className="hgrp-section-stack">
      {groups.map((group) => (
        <div key={group.id} className="hgrp-section-stack">
          <span className="hgrp-field-label-muted">{group.title}</span>
          <div className="hgrp-field-list">
            {group.parts.map((part) => (
              <SwitchField
                key={part.id}
                label={part.label}
                checked={part.visible}
                disabled={part.locked}
                onCheckedChange={(visible) => onToggle(group.id, part.id, visible)}
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
