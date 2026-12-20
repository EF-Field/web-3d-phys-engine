import { Component } from '@ecs/core/ecs/Component';

/**
 * Marks an entity as part of the scene's backdrop (the floor, a set): what a capture with a
 * transparent or keyed background leaves out, unless it is asked to keep it.
 */
export class BackdropTag extends Component {
  static componentName = 'BackdropTag';

  constructor() {
    super('BackdropTag');
  }
}
