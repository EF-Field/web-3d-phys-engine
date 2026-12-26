import type { ParamDefinition, ParamSchema } from '@renderer/params/schema';
import { useState } from 'react';
import {
  ColorField,
  RangeField,
  SelectField,
  SliderField,
  SwitchField,
  Vec3Field,
} from './ControlFields';

interface ParamFieldsProps {
  schema: ParamSchema;
  // The block's values by field name (a component or settings object holding them is fine)
  values: object;
  // A field's label by its definition's `label` key (its name without one); the name otherwise
  labels: Readonly<Record<string, unknown>>;
  // An enum option's label by the option's name; the name otherwise
  optionLabels?: Readonly<Record<string, string>>;
  // Which fields to show, in this order; every field of the schema when absent
  fields?: readonly string[];
  onChange: (name: string, value: unknown) => void;
}

function labelOf(labels: Readonly<Record<string, unknown>>, key: string): string {
  const label = labels[key];
  return typeof label === 'string' ? label : key;
}

/** A parameter block's controls, one by field, as its schema declares them. */
export function ParamFields({
  schema,
  values,
  labels,
  optionLabels = {},
  fields = Object.keys(schema),
  onChange,
}: ParamFieldsProps) {
  return (
    <>
      {fields.map((name) => (
        <ParamField
          key={name}
          name={name}
          definition={schema[name]}
          value={(values as Record<string, unknown>)[name] ?? schema[name].default}
          label={labelOf(labels, schema[name].label ?? name)}
          optionLabels={optionLabels}
          onChange={(value) => onChange(name, value)}
        />
      ))}
    </>
  );
}

interface ParamFieldProps {
  name: string;
  definition: ParamDefinition;
  value: unknown;
  label: string;
  optionLabels: Readonly<Record<string, string>>;
  onChange: (value: unknown) => void;
}

function ParamField({ name, definition, value, label, optionLabels, onChange }: ParamFieldProps) {
  switch (definition.type) {
    case 'f32':
    case 'i32':
      if (definition.commit === 'release') {
        return (
          <ReleasedSlider
            label={label}
            value={value as number}
            min={definition.min ?? 0}
            max={definition.max ?? 1}
            step={definition.step ?? (definition.type === 'i32' ? 1 : 0.01)}
            onCommit={(next) => onChange(definition.type === 'i32' ? Math.round(next) : next)}
          />
        );
      }
      return (
        <SliderField
          label={label}
          value={value as number}
          min={definition.min ?? 0}
          max={definition.max ?? 1}
          step={definition.step ?? (definition.type === 'i32' ? 1 : 0.01)}
          onChange={(next) => onChange(definition.type === 'i32' ? Math.round(next) : next)}
        />
      );
    case 'bool':
      return <SwitchField label={label} checked={value as boolean} onCheckedChange={onChange} />;
    case 'color':
      return (
        <ColorField
          label={label}
          value={value as number[]}
          onChange={(next) => onChange([next[0], next[1], next[2]])}
        />
      );
    case 'range':
      return (
        <RangeField
          label={label}
          value={value as [number, number]}
          min={definition.min}
          max={definition.max}
          step={definition.step}
          onChange={onChange}
        />
      );
    case 'enum':
      return (
        <SelectField
          label={label}
          value={value as string}
          options={definition.options.map((option) => ({
            value: option,
            label: optionLabels[option] ?? option,
          }))}
          onValueChange={onChange}
        />
      );
    case 'palette': {
      const colors = value as [number, number, number][];
      return (
        <>
          {colors.map((color, i) => (
            <ColorField
              key={`${name}:${i}`}
              label={`${label} ${i + 1}`}
              value={color}
              onChange={(next) =>
                onChange(colors.map((c, j) => (j === i ? [next[0], next[1], next[2]] : c)))
              }
            />
          ))}
        </>
      );
    }
    case 'vec3':
      return (
        <Vec3Field
          label={label}
          value={value as [number, number, number]}
          step={definition.step}
          min={definition.min}
          max={definition.max}
          onChange={onChange}
        />
      );
    default:
      return null;
  }
}

interface ReleasedSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onCommit: (value: number) => void;
}

// A slider that shows the value being dragged to and applies it when let go
function ReleasedSlider({ value, onCommit, ...props }: ReleasedSliderProps) {
  const [dragged, setDragged] = useState<number>();
  return (
    <SliderField
      {...props}
      value={dragged ?? value}
      onChange={setDragged}
      onCommit={(next) => {
        setDragged(undefined);
        onCommit(next);
      }}
    />
  );
}
