import type { Entity } from '@ecs/core/ecs/Entity';
import type { FolderApi, Pane } from 'tweakpane';
import { forceFieldInspector, meshRenderInspector, transform3DInspector } from './builtins';
import { buildInspectorFields, type InspectorField } from './fields';

// What one component type exposes to the entity inspector. A component becomes editable by
// declaring this once; nothing else in the UI names the component or its accessors. Fields that
// depend on what the component holds (which shape a region is) are given as a function of it,
// read when its folder is built.
export interface ComponentInspector<C> {
  componentName: string;
  title: string;
  fields: readonly InspectorField<C>[] | ((component: C) => readonly InspectorField<C>[]);
}

interface RegisteredInspector {
  componentName: string;
  title: string;
  build(folder: FolderApi, component: unknown): void;
}

const inspectors = new Map<string, RegisteredInspector>();

/**
 * Make a component type editable in the entity tab. The component's type is erased here — the
 * single cast in this file — so that the registry can hold every component kind while each
 * declaration stays checked against its own component at the point it is written.
 */
export function registerComponentInspector<C>(inspector: ComponentInspector<C>): void {
  inspectors.set(inspector.componentName, {
    componentName: inspector.componentName,
    title: inspector.title,
    build: (folder, component) => {
      const { fields } = inspector;
      const typed = component as C;
      buildInspectorFields(folder, typed, typeof fields === 'function' ? fields(typed) : fields);
    },
  });
}

registerComponentInspector(transform3DInspector);
registerComponentInspector(meshRenderInspector);
registerComponentInspector(forceFieldInspector);

export function hasInspectableComponent(entity: Entity): boolean {
  for (const componentName of inspectors.keys()) {
    if (entity.hasComponent(componentName)) {
      return true;
    }
  }
  return false;
}

/**
 * Build one folder per inspectable component the entity carries.
 */
export function buildEntityInspector(parent: FolderApi | Pane, entity: Entity): void {
  for (const inspector of inspectors.values()) {
    if (!entity.hasComponent(inspector.componentName)) {
      continue;
    }
    const folder = parent.addFolder({ title: inspector.title, expanded: true });
    inspector.build(folder, entity.getComponent(inspector.componentName));
  }
}
