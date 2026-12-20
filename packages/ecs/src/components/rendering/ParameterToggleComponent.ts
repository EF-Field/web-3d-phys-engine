import { Component } from '../../core/ecs/Component';
import { ToggleTimeline } from '../../systems/animation/parameterToggle';

export interface ParameterToggleComponentProps {
  // Id of the entity whose playing clip drives the toggle
  driver: string;
  // The clip parameter that drives it, by hash
  parameter: number;
  // It is wanted shown while the parameter is at most this
  shownAtMost: number;
  // Clip tags whose clips' parameter it does not follow: there it rests as if undriven
  ignoredIn?: readonly string[];
  // Clip tags in which it shows while the parameter does not drive it; elsewhere it hides
  shownUndrivenIn?: readonly string[];
  // Clip tags in which it is out of the scene while it does not show, rather than at its stow place
  absentIn?: readonly string[];
  enabled?: boolean;
  // What the driver's casts say of it, by skill (ParameterToggleComponent.bySkill)
  bySkill?: ReadonlyMap<string, readonly CastVisibility[]>;
}

/** From `start` seconds into a cast on, the entity is wanted shown or put away, until the cast ends. */
export interface CastVisibility {
  start: number;
  visible: boolean;
}

/**
 * An entity (a weapon in its holder's hand) shown and put away by a parameter of another
 * entity's clip, through the four-state machine of parameterToggle.ts: ParameterToggleSystem
 * runs it over the driver's clip play, writes the entity's own visibility, and plays the
 * transition effects (`appear` / `disappear`, entity render VFX registered on the entity's
 * EntityRenderVfxComponent) on the machine's clock.
 */
export class ParameterToggleComponent extends Component {
  static componentName = 'ParameterToggle';

  driver = '';
  parameter = 0;
  shownAtMost = 0;
  ignoredIn: readonly string[] = [];
  shownUndrivenIn: readonly string[] = [];
  absentIn: readonly string[] = [];
  // The owner's switch: off keeps the entity hidden whatever the clip wants
  enabled = true;
  // What the driver's casts (SkillCastComponent) say of it, by skill, in timeline order: while a
  // cast plays, the last entry it has reached decides over the clip's parameter
  bySkill: ReadonlyMap<string, readonly CastVisibility[]> = new Map();
  // The transition effects, and how long the disappear one keeps the entity drawn
  appear: readonly string[] = [];
  disappear: readonly string[] = [];
  disappearDuration = 0;
  timeline = new ToggleTimeline();

  constructor(props: ParameterToggleComponentProps) {
    super(ParameterToggleComponent.componentName);
    this.apply(props);
  }

  recreate(props: ParameterToggleComponentProps): void {
    this.reset();
    this.apply(props);
  }

  reset(): void {
    super.reset();
    this.driver = '';
    this.parameter = 0;
    this.shownAtMost = 0;
    this.ignoredIn = [];
    this.shownUndrivenIn = [];
    this.absentIn = [];
    this.enabled = true;
    this.bySkill = new Map();
    this.appear = [];
    this.disappear = [];
    this.disappearDuration = 0;
    this.timeline = new ToggleTimeline();
  }

  private apply(props: ParameterToggleComponentProps): void {
    this.driver = props.driver;
    this.parameter = props.parameter;
    this.shownAtMost = props.shownAtMost;
    this.ignoredIn = props.ignoredIn ?? [];
    this.shownUndrivenIn = props.shownUndrivenIn ?? [];
    this.absentIn = props.absentIn ?? [];
    this.enabled = props.enabled ?? true;
    this.bySkill = props.bySkill ?? new Map();
  }
}
