import { Component } from '@ecs/core/ecs/Component';

/** Marks an entity as one of the boxes the fires over the burning props are drawn in (FlameViewSystem). */
export class FlameViewComponent extends Component {
  static componentName = 'FlameView';

  constructor() {
    super(FlameViewComponent.componentName);
  }
}
