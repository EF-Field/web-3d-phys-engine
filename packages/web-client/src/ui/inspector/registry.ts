import { SelectionMarkerComponent } from '@ecs/components/rendering/SelectionMarkerComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { forceFieldInspector, meshRenderInspector, transform3DInspector } from './builtins';
import type { InspectorField } from './fields';

// What one component type exposes to the entity inspector. A component becomes editable by
// declaring this once; nothing else in the UI names the component or its accessors. Fields that
// depend on what the component holds (which shape a region is) are given as a function of it,
// read when its widgets are built.
export interface ComponentInspector<C> {
  componentName: string;
  title: string;
  fields: readonly InspectorField<C>[] | ((component: C) => readonly InspectorField<C>[]);
}

/** A component of an entity with what it exposes; each field takes that component. */
export interface InspectedComponent {
  title: string;
  component: unknown;
  fields: readonly InspectorField<unknown>[];
}

const inspectors = new Map<string, ComponentInspector<unknown>>();

/**
 * Make a component type editable in the entity inspectors. The component's type is erased here —
 * the single cast in this file — so that the registry can hold every component kind while each
 * declaration stays checked against its own component at the point it is written.
 */
export function registerComponentInspector<C>(inspector: ComponentInspector<C>): void {
  inspectors.set(inspector.componentName, inspector as ComponentInspector<unknown>);
}

registerComponentInspector(transform3DInspector);
registerComponentInspector(meshRenderInspector);
registerComponentInspector(forceFieldInspector);

/** The inspectable components the entity carries. */
export function inspectedComponents(entity: Entity): InspectedComponent[] {
  const found: InspectedComponent[] = [];
  for (const { componentName, title, fields } of inspectors.values()) {
    if (!entity.hasComponent(componentName)) continue;
    const component: unknown = entity.getComponent(componentName);
    found.push({
      title,
      component,
      fields: typeof fields === 'function' ? fields(component) : fields,
    });
  }
  return found;
}

/** Every entity of the world with something to inspect; an outline (`showBounds`) is not one. */
export function inspectableEntities(world: World): Entity[] {
  const names = [...inspectors.keys()];
  return world.getEntitiesByCondition(
    (entity) =>
      names.some((name) => entity.hasComponent(name)) &&
      !entity.hasComponent(SelectionMarkerComponent.componentName),
  );
}

export function entityTitle(entity: Entity): string {
  const label = entity.getLabel();
  return label ? `${label} (${entity.type})` : `${entity.type} #${entity.numericId}`;
}
