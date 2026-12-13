import { Component } from '../../core/ecs/Component';

/**
 * What a drawn part of a force field is (ForceFieldViewSystem): the star on its source, the ring
 * at the edge of its region, or the shell within which it beats gravity.
 */
export type ForceFieldPart = 'source' | 'reach' | 'hold';

/** Marks an entity the force field view drew, and says which part of a field it is. */
export class ForceFieldViewComponent extends Component {
  static componentName = 'ForceFieldView';

  part: ForceFieldPart = 'source';

  constructor(props: { part: ForceFieldPart }) {
    super(ForceFieldViewComponent.componentName);
    this.part = props.part;
  }

  recreate(props: { part: ForceFieldPart }): void {
    this.reset();
    this.part = props.part;
  }

  reset(): void {
    super.reset();
    this.part = 'source';
  }
}
