import { Component } from '../../core/ecs/Component';

/**
 * What a drawn part of a force field's well is (FieldWellViewSystem): the mark on the well itself,
 * or the calm about it, where the fields and gravity together accelerate next to nothing.
 */
export type FieldWellPart = 'well' | 'calm';

/** Marks an entity the field well view drew, and says which part of a well it is. */
export class FieldWellViewComponent extends Component {
  static componentName = 'FieldWellView';

  part: FieldWellPart = 'well';

  constructor(props: { part: FieldWellPart }) {
    super(FieldWellViewComponent.componentName);
    this.part = props.part;
  }

  recreate(props: { part: FieldWellPart }): void {
    this.reset();
    this.part = props.part;
  }

  reset(): void {
    super.reset();
    this.part = 'well';
  }
}
