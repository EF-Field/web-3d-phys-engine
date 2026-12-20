import { Component } from '../../core/ecs/Component';

/** A clip by name, or the part of it between two of its times. */
export interface ClipSpan {
  clip: string;
  // Seconds into the clip; absent: from its start, to its end
  start?: number;
  end?: number;
}

export interface ClipVisibilityComponentProps {
  // Id of the entity whose playing clip decides
  driver: string;
  // Whether it shows while no clip says otherwise
  visible?: boolean;
  // Where in the driver's clips it shows, and where it hides; where both say so it hides
  shownIn?: readonly ClipSpan[];
  hiddenIn?: readonly ClipSpan[];
}

/**
 * An entity shown or hidden for as long as another entity plays certain clips: a prop a move
 * brings out, the weapon it takes the place of. A span ends with its clip at the latest, and a clip
 * that does not loop has ended once it is held on its last frame; outside the spans the entity is
 * as `visible` says. ClipVisibilitySystem writes the entity's own visibility from it.
 */
export class ClipVisibilityComponent extends Component {
  static componentName = 'ClipVisibility';

  driver = '';
  visible = false;
  shownIn: readonly ClipSpan[] = [];
  hiddenIn: readonly ClipSpan[] = [];

  constructor(props: ClipVisibilityComponentProps) {
    super(ClipVisibilityComponent.componentName);
    this.apply(props);
  }

  recreate(props: ClipVisibilityComponentProps): void {
    this.reset();
    this.apply(props);
  }

  reset(): void {
    super.reset();
    this.driver = '';
    this.visible = false;
    this.shownIn = [];
    this.hiddenIn = [];
  }

  private apply(props: ClipVisibilityComponentProps): void {
    this.driver = props.driver;
    this.visible = props.visible ?? false;
    this.shownIn = props.shownIn ?? [];
    this.hiddenIn = props.hiddenIn ?? [];
  }
}
