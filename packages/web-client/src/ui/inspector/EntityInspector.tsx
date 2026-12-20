import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { boundsShown, showBounds } from '@ecs/entities/selection';
import { IconButton } from '@radix-ui/themes';
import { Command } from 'cmdk';
import { RefreshCw, Search } from 'lucide-react';
import { useState } from 'react';
import { NumberField, SliderField, SwitchField, Vec3Field } from '../hgrp/components/ControlFields';
import { DEGREES_PER_RADIAN, type InspectorField } from './fields';
import { entityTitle, inspectableEntities, inspectedComponents } from './registry';

// cmdk mounts every item it is given: a longer list is cut and asks for a search
const LIST_LIMIT = 200;

export interface EntityInspectorText {
  entitySearch: string;
  entityRefresh: string;
  entityNoMatch: string;
  entityMore: (hidden: number) => string;
  entityBounds: string;
}

export const ENTITY_INSPECTOR_TEXT: EntityInspectorText = {
  entitySearch: 'Search entities…',
  entityRefresh: 'Refresh list',
  entityNoMatch: 'No matching entity',
  entityMore: (hidden) => `${hidden} more, narrow the search`,
  entityBounds: 'Outline bounds',
};

interface EntityInspectorProps {
  world: World;
  text?: EntityInspectorText;
}

/**
 * The world's entities, searched by name, and the components of the one chosen. The list is
 * read when it opens and on demand: entities come and go while it is open.
 */
export function EntityInspector({ world, text: t = ENTITY_INSPECTOR_TEXT }: EntityInspectorProps) {
  const [entities, setEntities] = useState(() => inspectableEntities(world));
  const [query, setQuery] = useState('');
  const [chosenId, setChosenId] = useState<string>();

  const needle = query.trim().toLowerCase();
  const matched = entities.filter((entity) => entityTitle(entity).toLowerCase().includes(needle));
  // By id and from the world: an entity removed since the list was read is pooled for another
  const chosen = chosenId === undefined ? undefined : world.getEntityById(chosenId);

  return (
    <div className="hgrp-entity-inspector">
      <Command shouldFilter={false} className="hgrp-entity-list">
        <div className="hgrp-cmdk-input-wrap">
          <Search size={14} />
          <Command.Input
            value={query}
            onValueChange={setQuery}
            className="hgrp-cmdk-input"
            placeholder={t.entitySearch}
          />
          <IconButton
            size="1"
            variant="ghost"
            color="gray"
            aria-label={t.entityRefresh}
            title={t.entityRefresh}
            onClick={() => setEntities(inspectableEntities(world))}
          >
            <RefreshCw size={13} />
          </IconButton>
        </div>
        <Command.List className="hgrp-cmdk-list">
          <Command.Empty className="hgrp-cmdk-empty">{t.entityNoMatch}</Command.Empty>
          {matched.slice(0, LIST_LIMIT).map((entity) => (
            <Command.Item
              key={entity.id}
              value={entity.id}
              className={`hgrp-cmdk-item${entity.id === chosenId ? ' active' : ''}`}
              onSelect={() => setChosenId(entity.id === chosenId ? undefined : entity.id)}
            >
              <span className="hgrp-clip-trigger-name">{entityTitle(entity)}</span>
            </Command.Item>
          ))}
          {matched.length > LIST_LIMIT && (
            <div className="hgrp-cmdk-empty">{t.entityMore(matched.length - LIST_LIMIT)}</div>
          )}
        </Command.List>
      </Command>
      {chosen && <EntityFields key={chosen.id} world={world} entity={chosen} text={t} />}
    </div>
  );
}

interface EntityFieldsProps {
  world: World;
  entity: Entity;
  text: EntityInspectorText;
}

function EntityFields({ world, entity, text: t }: EntityFieldsProps) {
  const [, setTick] = useState(0);
  const bump = () => setTick((n) => n + 1);
  return (
    <div className="hgrp-entity-fields">
      <SwitchField
        label={t.entityBounds}
        checked={boundsShown(world, entity)}
        onCheckedChange={(shown) => {
          showBounds(world, entity, shown);
          bump();
        }}
      />
      {inspectedComponents(entity).map(({ title, component, fields }) => (
        <div key={title} className="hgrp-entity-fields">
          <div className="hgrp-cmdk-group-heading">{title}</div>
          {fields.map((field) => (
            <ComponentField key={field.key} field={field} component={component} onChange={bump} />
          ))}
        </div>
      ))}
    </div>
  );
}

interface ComponentFieldProps {
  field: InspectorField<unknown>;
  component: unknown;
  onChange: () => void;
}

function ComponentField({ field, component, onChange }: ComponentFieldProps) {
  const label = field.label ?? field.key;
  switch (field.kind) {
    case 'boolean':
      return (
        <SwitchField
          label={label}
          checked={field.get(component)}
          onCheckedChange={(checked) => {
            field.set(component, checked);
            onChange();
          }}
        />
      );
    case 'number': {
      const { min, max, step } = field;
      const shared = {
        label,
        step,
        value: field.get(component),
        onChange: (value: number) => {
          field.set(component, value);
          onChange();
        },
      };
      return min !== undefined && max !== undefined ? (
        <SliderField {...shared} min={min} max={max} />
      ) : (
        <NumberField {...shared} min={min} max={max} />
      );
    }
    case 'vec3': {
      const scale = field.degrees ? DEGREES_PER_RADIAN : 1;
      const [x, y, z] = field.get(component);
      return (
        <Vec3Field
          label={label}
          // Degrees keep their decimals: the step is the arrows', not the precision
          step={field.step ?? (field.degrees ? 0.5 : 0.05)}
          value={[x * scale, y * scale, z * scale]}
          onChange={(next) => {
            field.set(component, [next[0] / scale, next[1] / scale, next[2] / scale]);
            onChange();
          }}
        />
      );
    }
  }
}
