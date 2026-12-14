import { Component } from '@ecs/core/ecs/Component';
import type { ReactiveBodyComponent } from './ReactiveBodyComponent';

export interface ElectricSourceProps {
  target: ReactiveBodyComponent;
  // V the source holds against the earth
  volts: number;
  // S of the source's own resistance and its lead to the target, in series
  conductance: number;
}

/**
 * Something outside the reaction world that holds a potential on a body through a lead: a
 * battery, a generator, a skill. It gives or takes whatever charge that needs; the heat in its
 * own resistance is its own.
 */
export class ElectricSourceComponent extends Component {
  static componentName = 'ElectricSource';
  // One of a scene and holding its whole state: a removed one is not kept for another scene
  static poolConfig = { initialSize: 0, maxSize: 0 };

  target: ReactiveBodyComponent;
  volts: number;
  conductance: number;
  on = true;

  constructor(props: ElectricSourceProps) {
    super(ElectricSourceComponent.componentName);
    this.target = props.target;
    this.volts = props.volts;
    this.conductance = props.conductance;
  }
}
