import * as Accordion from '@radix-ui/react-accordion';
import {
  Badge,
  Button,
  IconButton,
  Popover,
  Select,
  Slider,
  Switch,
  Tooltip,
} from '@radix-ui/themes';
import { ChevronRight, CircleHelp, RotateCcw } from 'lucide-react';
import { ReactNode, useState } from 'react';

interface SliderFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  onCommit?: (value: number) => void;
}

export function SliderField({
  label,
  value,
  min,
  max,
  step = 0.01,
  onChange,
  onCommit,
}: SliderFieldProps) {
  const safeValue = Number.isFinite(value) ? value : min;
  const clamped = Math.min(max, Math.max(min, safeValue));
  const decimals = step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 4;

  return (
    <div className="hgrp-field-block">
      <div className="hgrp-field-header">
        <span className="hgrp-field-label" title={label}>
          {label}
        </span>
        <input
          type="number"
          className="hgrp-number-input"
          value={Number(safeValue.toFixed(decimals))}
          min={min}
          max={max}
          step={step}
          onChange={(event) => {
            const parsed = Number.parseFloat(event.target.value);
            if (!Number.isFinite(parsed)) return;
            onChange(parsed);
            onCommit?.(parsed);
          }}
        />
      </div>
      <Slider
        size="1"
        min={min}
        max={max}
        step={step}
        value={[clamped]}
        onValueChange={([next]) => onChange(next)}
        onValueCommit={([next]) => onCommit?.(next)}
      />
    </div>
  );
}

interface NumberFieldProps {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (value: number) => void;
}

/** A number with no range to slide over. */
export function NumberField({ label, value, min, max, step = 0.01, onChange }: NumberFieldProps) {
  return (
    <label className="hgrp-field-row">
      <span className="hgrp-field-label" title={label}>
        {label}
      </span>
      <input
        type="number"
        className="hgrp-number-input"
        value={Number(value.toFixed(step >= 1 ? 0 : 3))}
        min={min}
        max={max}
        step={step}
        onChange={(event) => {
          const parsed = Number.parseFloat(event.target.value);
          if (Number.isFinite(parsed)) onChange(parsed);
        }}
      />
    </label>
  );
}

interface RangeFieldProps {
  label: string;
  value: readonly [number, number];
  min: number;
  max: number;
  step?: number;
  onChange: (value: [number, number]) => void;
}

/** An interval [low, high]: a slider with two thumbs. */
export function RangeField({ label, value, min, max, step = 0.01, onChange }: RangeFieldProps) {
  const decimals = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
  return (
    <div className="hgrp-field-block">
      <div className="hgrp-field-header">
        <span className="hgrp-field-label" title={label}>
          {label}
        </span>
        <span className="hgrp-mono">
          {value[0].toFixed(decimals)} – {value[1].toFixed(decimals)}
        </span>
      </div>
      <Slider
        size="1"
        min={min}
        max={max}
        step={step}
        minStepsBetweenThumbs={0}
        value={[value[0], value[1]]}
        onValueChange={([low, high]) => onChange([low, high])}
      />
    </div>
  );
}

/** A row of colour swatches (linear RGB shown as is), to show what a choice holds. */
export function PaletteStrip({ colors }: { colors: readonly (readonly number[])[] }) {
  return (
    <div className="hgrp-palette-strip">
      {colors.map((color, i) => (
        <span
          key={i}
          className="hgrp-color-swatch"
          style={{ backgroundColor: floatToHex(color) }}
        />
      ))}
    </div>
  );
}

interface SwitchFieldProps {
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
}

export function SwitchField({ label, checked, onCheckedChange, disabled }: SwitchFieldProps) {
  return (
    <label className="hgrp-field-row">
      <span className="hgrp-field-label" title={label}>
        {label}
      </span>
      <Switch size="1" checked={checked} disabled={disabled} onCheckedChange={onCheckedChange} />
    </label>
  );
}

export interface SelectOption {
  value: string;
  label: string;
  // The heading it is listed under; options of one group follow one another
  group?: string;
}

interface SelectFieldProps {
  label: string;
  // Told on an icon beside the label
  hint?: string;
  value: string;
  options: readonly SelectOption[];
  onValueChange: (value: string) => void;
  // Shown for the value ''
  placeholder?: string;
  // A switch beside the choice: whether there is one at all
  toggle?: { checked: boolean; onCheckedChange: (checked: boolean) => void };
}

// A tooltip opens under a pointer only: a tap has to open it as well
function FieldHint({ label, hint }: { label: string; hint: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Tooltip content={hint} maxWidth="280px" open={open} onOpenChange={setOpen}>
      <IconButton
        size="1"
        variant="ghost"
        color="gray"
        aria-label={label}
        onClick={(event) => {
          // Else the click closes it
          event.preventDefault();
          setOpen(true);
        }}
      >
        <CircleHelp size={13} />
      </IconButton>
    </Tooltip>
  );
}

function byGroup(options: readonly SelectOption[]): SelectOption[][] {
  const groups: SelectOption[][] = [];
  for (const option of options) {
    const last = groups.at(-1);
    if (last && last[0].group === option.group) last.push(option);
    else groups.push([option]);
  }
  return groups;
}

export function SelectField(props: SelectFieldProps) {
  const { label, hint, value, options, onValueChange, placeholder, toggle } = props;
  return (
    <div className="hgrp-field-row">
      <div className="hgrp-field-name">
        <span className="hgrp-field-label" title={label}>
          {label}
        </span>
        {hint && <FieldHint label={label} hint={hint} />}
      </div>
      <div className="hgrp-select-control">
        <Select.Root size="1" value={value} onValueChange={onValueChange}>
          <Select.Trigger placeholder={placeholder} />
          <Select.Content position="popper">
            {byGroup(options).map((group) => (
              <Select.Group key={group[0].value}>
                {group[0].group !== undefined && <Select.Label>{group[0].group}</Select.Label>}
                {group.map((option) => (
                  <Select.Item key={option.value} value={option.value}>
                    {option.label}
                  </Select.Item>
                ))}
              </Select.Group>
            ))}
          </Select.Content>
        </Select.Root>
        {toggle && (
          <Switch
            size="1"
            aria-label={label}
            checked={toggle.checked}
            onCheckedChange={toggle.onCheckedChange}
          />
        )}
      </div>
    </div>
  );
}

interface Vec3FieldProps {
  label: string;
  value: readonly [number, number, number];
  step?: number;
  min?: number;
  max?: number;
  onChange: (next: [number, number, number]) => void;
}

const AXES = ['x', 'y', 'z'] as const;

export function Vec3Field({ label, value, step = 0.05, min, max, onChange }: Vec3FieldProps) {
  return (
    <div className="hgrp-field-block">
      <span className="hgrp-field-label">{label}</span>
      <div className="hgrp-vec3-grid">
        {AXES.map((axis, index) => (
          <label key={axis} className="hgrp-vec3-cell">
            <span className="hgrp-vec3-axis">{axis}</span>
            <input
              type="number"
              value={Number(value[index].toFixed(step >= 1 ? 0 : 2))}
              step={step}
              min={min}
              max={max}
              onChange={(event) => {
                const parsed = Number.parseFloat(event.target.value);
                if (!Number.isFinite(parsed)) return;
                const next: [number, number, number] = [value[0], value[1], value[2]];
                next[index] = parsed;
                onChange(next);
              }}
            />
          </label>
        ))}
      </div>
    </div>
  );
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, Number.isFinite(n) ? n : 0));
}

export function floatToHex(color: readonly number[]): string {
  const hex = (v: number) =>
    Math.round(clamp01(v) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${hex(color[0])}${hex(color[1])}${hex(color[2])}`;
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  return [r, g, b];
}

interface ColorFieldProps {
  label: string;
  value: readonly number[];
  hasAlpha?: boolean;
  onChange: (next: number[]) => void;
}

export function ColorField({ label, value, hasAlpha = false, onChange }: ColorFieldProps) {
  const hex = floatToHex(value);
  const alpha = hasAlpha ? clamp01(value[3] ?? 1) : 1;
  const swatchCss = hasAlpha
    ? `rgba(${Math.round(clamp01(value[0]) * 255)}, ${Math.round(clamp01(value[1]) * 255)}, ${Math.round(clamp01(value[2]) * 255)}, ${alpha})`
    : hex;

  return (
    <div className="hgrp-field-row">
      <span className="hgrp-field-label" title={label}>
        {label}
      </span>
      <Popover.Root>
        <Popover.Trigger>
          <button type="button" className="hgrp-color-trigger">
            <span className="hgrp-color-swatch" style={{ backgroundColor: swatchCss }} />
            <span>{hex.toUpperCase()}</span>
          </button>
        </Popover.Trigger>
        <Popover.Content className="hgrp-color-popover" sideOffset={6} align="end">
          <div className="hgrp-native-color-row">
            <input
              type="color"
              className="hgrp-native-color-input"
              value={hex}
              onChange={(event) => {
                const [r, g, b] = hexToRgb(event.target.value);
                onChange(hasAlpha ? [r, g, b, alpha] : [r, g, b]);
              }}
            />
            <span className="hgrp-mono">{hex.toUpperCase()}</span>
          </div>
          {(['R', 'G', 'B'] as const).map((channel, idx) => (
            <SliderField
              key={channel}
              label={channel}
              value={value[idx]}
              min={0}
              max={1}
              step={0.01}
              onChange={(next) => {
                const updated = [...value];
                updated[idx] = next;
                onChange(updated);
              }}
            />
          ))}
          {hasAlpha && (
            <SliderField
              label="A"
              value={alpha}
              min={0}
              max={1}
              step={0.01}
              onChange={(next) => onChange([value[0], value[1], value[2], next])}
            />
          )}
        </Popover.Content>
      </Popover.Root>
    </div>
  );
}

export function ResetButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <div>
      <Button size="1" variant="soft" color="gray" onClick={onClick}>
        <RotateCcw size={12} />
        {label}
      </Button>
    </div>
  );
}

export interface SectionDefinition {
  id: string;
  title: string;
  badge?: string;
  defaultOpen?: boolean;
  render: () => ReactNode;
}

interface LazyAccordionProps {
  sections: readonly SectionDefinition[];
  openValues?: string[];
  onOpenChange?: (values: string[]) => void;
}

export function LazyAccordion({ sections, openValues, onOpenChange }: LazyAccordionProps) {
  const [internalOpen, setInternalOpen] = useState<string[]>(() =>
    sections.filter((s) => s.defaultOpen).map((s) => s.id),
  );
  const currentOpen = openValues ?? internalOpen;
  const handleChange = onOpenChange ?? setInternalOpen;
  const openSet = new Set(currentOpen);

  return (
    <Accordion.Root
      type="multiple"
      className="hgrp-accordion"
      value={currentOpen}
      onValueChange={handleChange}
    >
      {sections.map((section) => {
        const isOpen = openSet.has(section.id);
        return (
          <Accordion.Item key={section.id} value={section.id} className="hgrp-acc-item">
            <Accordion.Header className="hgrp-acc-header">
              <Accordion.Trigger className="hgrp-acc-trigger">
                <span className="hgrp-acc-title">
                  <ChevronRight size={14} className="hgrp-acc-chevron" />
                  <span>{section.title}</span>
                </span>
                {section.badge && (
                  <Badge size="1" color="amber" variant="soft">
                    {section.badge}
                  </Badge>
                )}
              </Accordion.Trigger>
            </Accordion.Header>
            {isOpen && (
              <Accordion.Content className="hgrp-acc-content">{section.render()}</Accordion.Content>
            )}
          </Accordion.Item>
        );
      })}
    </Accordion.Root>
  );
}
