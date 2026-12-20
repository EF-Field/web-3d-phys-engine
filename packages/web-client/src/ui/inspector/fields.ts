import type { Vec3 } from '@ecs/types/types';

interface FieldBase {
  key: string;
  label?: string;
}

export interface Vec3Field<C> extends FieldBase {
  kind: 'vec3';
  get(component: C): Vec3;
  set(component: C, value: Vec3): void;
  step?: number;
  // Component stores radians, the widget edits degrees.
  degrees?: boolean;
}

export interface NumberField<C> extends FieldBase {
  kind: 'number';
  get(component: C): number;
  set(component: C, value: number): void;
  min?: number;
  max?: number;
  step?: number;
}

export interface BooleanField<C> extends FieldBase {
  kind: 'boolean';
  get(component: C): boolean;
  set(component: C, value: boolean): void;
}

// One editable value on a component, declared as a get/set pair so a widget never needs to
// know how the component stores it: Transform3D exposes a mutable Vec3 array, the render
// component only accepts whole-property updates, and both are described the same way here.
export type InspectorField<C> = Vec3Field<C> | NumberField<C> | BooleanField<C>;

export const DEGREES_PER_RADIAN = 180 / Math.PI;
