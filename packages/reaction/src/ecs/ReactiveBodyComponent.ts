import { Component } from '@ecs/core/ecs/Component';
import type { Body } from '../core/body';
import type { Vec3 } from '../core/geometry';
import type { Source } from '../core/step';

export interface ReactiveBodyProps {
  body: Body;
}

/** An entity that carries conserved quantities, and what feeds or drains it from outside. */
export class ReactiveBodyComponent extends Component {
  static componentName = 'ReactiveBody';

  body: Body;
  sources: Source[] = [];
  // Where it rests, in meters: the middle of its underside. What it touches and whose flame
  // reaches it follow from this and its size
  base: Vec3 = [0, 0, 0];
  // m its surface stays from what it lies against; the rules' joint gap when unset
  gap: number | undefined = undefined;
  // The carrier below it: where the liquid it sheds goes
  drain: ReactiveBodyComponent | undefined = undefined;

  constructor(props: ReactiveBodyProps) {
    super(ReactiveBodyComponent.componentName);
    this.body = props.body;
  }
}
