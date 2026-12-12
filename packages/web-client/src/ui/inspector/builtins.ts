import { ForceFieldComponent } from '@ecs/components/physics/ForceFieldComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { MeshRenderComponent } from '@ecs/components/rendering/render/MeshRenderComponent';
import type { Physics } from '@physics';
import type { InspectorField } from './fields';
import type { ComponentInspector } from './registry';

// `fixed` is editable because it is what makes the position/rotation/scale widgets above it
// do nothing: Transform3D drops every write while it is set.
export const transform3DInspector: ComponentInspector<Transform3DComponent> = {
  componentName: Transform3DComponent.componentName,
  title: 'Transform',
  fields: [
    {
      kind: 'vec3',
      key: 'position',
      get: (component) => component.getPosition(),
      set: (component, value) => component.setPosition(value),
    },
    {
      kind: 'vec3',
      key: 'rotation',
      degrees: true,
      get: (component) => component.getRotation(),
      set: (component, value) => component.setRotation(value),
    },
    {
      kind: 'vec3',
      key: 'scale',
      step: 0.01,
      get: (component) => component.getScale(),
      set: (component, value) => component.setScale(value),
    },
    {
      kind: 'boolean',
      key: 'fixed',
      get: (component) => component.fixed,
      set: (component, value) => {
        component.fixed = value;
      },
    },
  ],
};

export const meshRenderInspector: ComponentInspector<MeshRenderComponent> = {
  componentName: MeshRenderComponent.componentName,
  title: 'Render',
  fields: [
    {
      kind: 'boolean',
      key: 'visible',
      get: (component) => component.visible,
      set: (component, value) => {
        component.visible = value;
      },
    },
    {
      kind: 'boolean',
      key: 'castShadow',
      get: (component) => component.castShadow,
      set: (component, value) => {
        component.castShadow = value;
      },
    },
    {
      kind: 'number',
      key: 'renderOrder',
      step: 1,
      get: (component) => component.renderOrder,
      set: (component, value) => {
        component.renderOrder = value;
      },
    },
  ],
};

type Field = InspectorField<ForceFieldComponent>;

function isVec3(value: unknown): value is Physics.Vec3 {
  return Array.isArray(value) && value.length === 3 && value.every((v) => typeof v === 'number');
}

/**
 * A field for every number and vec3 a plain value object of the component holds (a region's
 * radius and center, a law's strength), labelled `<group>.<key>`. The object is edited by
 * replacing it whole: the systems that act by a field read it afresh every frame and never keep
 * the one they were handed.
 */
function valueFields<V extends object>(
  group: string,
  value: V,
  read: (component: ForceFieldComponent) => V,
  write: (component: ForceFieldComponent, next: V) => void,
): Field[] {
  const fields: Field[] = [];
  const at = (component: ForceFieldComponent, key: string) => {
    const source: object = read(component);
    return Reflect.get(source, key);
  };
  for (const [key, current] of Object.entries(value)) {
    const label = `${group}.${key}`;
    const replace = (component: ForceFieldComponent, next: unknown) =>
      write(component, { ...read(component), [key]: next });
    if (typeof current === 'number') {
      fields.push({
        kind: 'number',
        key: label,
        step: 0.05,
        get: (component) => at(component, key),
        set: replace,
      });
    } else if (isVec3(current)) {
      fields.push({
        kind: 'vec3',
        key: label,
        get: (component) => at(component, key),
        set: replace,
      });
    }
  }
  return fields;
}

// Lengths in world units about the entity's position, accelerations in m/s², as the component
// holds them. Which fields there are follows the region's shape and the law's kind.
export const forceFieldInspector: ComponentInspector<ForceFieldComponent> = {
  componentName: ForceFieldComponent.componentName,
  title: 'Force field',
  fields: (field) => [
    ...valueFields(
      'region',
      field.region,
      (component) => component.region,
      (component, region) => {
        component.region = region;
      },
    ),
    ...valueFields(
      'law',
      field.law,
      (component) => component.law,
      (component, law) => {
        component.law = law;
      },
    ),
    {
      kind: 'number',
      key: 'damping',
      min: 0,
      step: 0.1,
      get: (component) => component.damping,
      set: (component, value) => {
        component.damping = value;
      },
    },
    {
      kind: 'number',
      key: 'delay',
      min: 0,
      step: 0.05,
      get: (component) => component.delay,
      set: (component, value) => {
        component.delay = value;
      },
    },
  ],
};
