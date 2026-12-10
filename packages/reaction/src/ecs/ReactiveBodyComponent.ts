import { Component } from '@ecs/core/ecs/Component';
import type { Body } from '../core/body';
import type { Source } from '../core/step';

export interface ReactiveBodyProps {
  body: Body;
}

/** An entity that carries conserved quantities, and what feeds or drains it from outside. */
export class ReactiveBodyComponent extends Component {
  static componentName = 'ReactiveBody';

  body: Body;
  sources: Source[] = [];
  // The carrier below it: where the liquid it sheds goes
  drain: ReactiveBodyComponent | undefined = undefined;

  constructor(props: ReactiveBodyProps) {
    super(ReactiveBodyComponent.componentName);
    this.body = props.body;
  }
}
