import { Component } from '../../core/ecs/Component';

export interface LightGroupMember {
  // Id of a light entity (LightSource3DComponent)
  light: string;
  // A faded member's weight follows its group's alpha; an unfaded one is fully on while its
  // group is lit at all, and switches off with it
  faded: boolean;
}

export interface LightGroupsComponentProps {
  groups: ReadonlyMap<string, readonly LightGroupMember[]>;
  // The group lit at once; absent, every group is dark
  target?: string;
  // Seconds a cross-fade between groups takes
  fadeSeconds: number;
  // Screen -> the group lit for it, for lighting by screen (`lightScreen`)
  screens?: Readonly<Record<string, string>>;
}

/**
 * Sets of lights of which one is lit at a time, cross-fading on a change: a lighting setup per
 * screen of a UI, say. LightGroupSystem raises the target group's alpha to 1 and lowers every
 * other lit group's to 0 at `1 / fadeSeconds` per second, and writes each member light's
 * `weight` from its group's alpha. Change the target with `light`.
 */
export class LightGroupsComponent extends Component {
  static componentName = 'LightGroups';

  groups: ReadonlyMap<string, readonly LightGroupMember[]> = new Map();
  target: string | undefined = undefined;
  fadeSeconds = 1;
  screens: Readonly<Record<string, string>> = {};
  // Group -> current alpha; a group absent from it is dark
  readonly alpha = new Map<string, number>();

  constructor(props: LightGroupsComponentProps) {
    super(LightGroupsComponent.componentName);
    this.apply(props);
  }

  recreate(props: LightGroupsComponentProps): void {
    this.reset();
    this.apply(props);
  }

  reset(): void {
    super.reset();
    this.groups = new Map();
    this.target = undefined;
    this.fadeSeconds = 1;
    this.screens = {};
    this.alpha.clear();
  }

  /** Lights `target`: cross-faded from what is lit now, or at once with `fade` off. */
  light(target: string | undefined, { fade = true }: { fade?: boolean } = {}): void {
    this.target = target;
    if (fade) return;
    this.alpha.clear();
    if (target !== undefined) this.alpha.set(target, 1);
  }

  /** Lights the group of `screen`; a screen without one leaves every group dark. */
  lightScreen(screen: string, options: { fade?: boolean } = {}): void {
    this.light(this.screens[screen], options);
  }

  private apply(props: LightGroupsComponentProps): void {
    this.groups = props.groups;
    this.fadeSeconds = props.fadeSeconds;
    this.screens = props.screens ?? {};
    this.light(props.target, { fade: false });
  }
}
