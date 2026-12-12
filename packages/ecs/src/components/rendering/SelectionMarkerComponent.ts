import { Component } from '../../core/ecs/Component';
import type { EntityOwnerLink } from '../../core/ecs/types';

export interface SelectionMarkerComponentProps {
  // Id of the entity the marker outlines
  target: string;
}

/**
 * Makes its entity the outline of another: a wire box SelectionMarkerSystem lays
 * over the target's world bounds every frame (entities/selection.ts creates it). The marker
 * belongs to its target: removing the target removes it.
 */
export class SelectionMarkerComponent extends Component implements EntityOwnerLink {
  static componentName = 'SelectionMarker';

  target: string;

  constructor(props: SelectionMarkerComponentProps) {
    super(SelectionMarkerComponent.componentName);
    this.target = props.target;
  }

  get ownerEntityId(): string {
    return this.target;
  }

  recreate(props: SelectionMarkerComponentProps): void {
    this.reset();
    this.target = props.target;
  }

  reset(): void {
    super.reset();
    this.target = '';
  }
}
