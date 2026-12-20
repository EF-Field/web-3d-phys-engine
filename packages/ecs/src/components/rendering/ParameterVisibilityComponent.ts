import { Component } from '../../core/ecs/Component';

/** One part of the entity's model that an animation parameter shows and hides. */
export interface ParameterVisibilityBinding {
  // Mesh instances of the part, as MeshRenderComponent addresses them
  instances: readonly number[];
  // The AnimCurvesComponent curve that hides it, by hash; null: shown whatever the clip does
  parameter: number | null;
  // Index of the binding this part is carried by: a hidden carrier hides what it carries
  host?: number;
  // Clip tags in which the part shows whatever its parameter says
  shownIn?: readonly string[];
}

export interface ParameterVisibilityComponentProps {
  bindings: readonly ParameterVisibilityBinding[];
  // A part shows while its parameter is below this
  hiddenFrom: number;
  // The value of a parameter no playing clip drives
  defaultValue?: number;
  // Parts show only while the playing clip is a state of the entity's AnimatorStateComponent
  animatorStatesOnly?: boolean;
  // Clip tags whose clips count as such a state
  alsoIn?: readonly string[];
}

/**
 * Parts of an entity's model (props grafted onto a character) shown and hidden by its
 * animation's parameter curves, frame by frame. ParameterVisibilitySystem writes the parts'
 * instance visibility and `shown`, where an entity hanging on a part
 * (VisibilityParentComponent.part) reads whether its part is drawn.
 */
export class ParameterVisibilityComponent extends Component {
  static componentName = 'ParameterVisibility';

  bindings: readonly ParameterVisibilityBinding[] = [];
  hiddenFrom = 0;
  defaultValue = 0;
  animatorStatesOnly = false;
  alsoIn: readonly string[] = [];
  // Per binding, whether the part is drawn this frame, its carriers' visibility included
  shown: boolean[] = [];

  constructor(props: ParameterVisibilityComponentProps) {
    super(ParameterVisibilityComponent.componentName);
    this.apply(props);
  }

  recreate(props: ParameterVisibilityComponentProps): void {
    this.reset();
    this.apply(props);
  }

  reset(): void {
    super.reset();
    this.bindings = [];
    this.hiddenFrom = 0;
    this.defaultValue = 0;
    this.animatorStatesOnly = false;
    this.alsoIn = [];
    this.shown = [];
  }

  private apply(props: ParameterVisibilityComponentProps): void {
    this.bindings = props.bindings;
    this.hiddenFrom = props.hiddenFrom;
    this.defaultValue = props.defaultValue ?? 0;
    this.animatorStatesOnly = props.animatorStatesOnly ?? false;
    this.alsoIn = props.alsoIn ?? [];
    this.shown = props.bindings.map(() => false);
  }
}
