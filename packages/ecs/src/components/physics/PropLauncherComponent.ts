import { mersenne } from 'pure-rand/generator/mersenne';
import { Component } from '../../core/ecs/Component';

export interface PropLauncherProps {
  // The entity whose prop field (RigidPropsComponent) it throws from, and of which kind
  field: string;
  kind: number;
  // Props a second
  rate: number;
  // m/s along the ground each is thrown at
  speed: number;
  // Metres: the disc about what it aims at each lands somewhere over
  spread: number;
  // What each prop's size is drawn from, times its kind's
  size: [number, number];
  seed: number;
}

/**
 * Throws the props of another entity's field at the controlled character, from where its own
 * entity stands (PropLauncherSystem): `rate` a second, each on the arc that lands it about the
 * character, its dormant ones first and then the oldest thrown again.
 */
export class PropLauncherComponent extends Component {
  static componentName = 'PropLauncher';

  field = '';
  kind = 0;
  rate = 0;
  speed = 0;
  spread = 0;
  size: [number, number] = [1, 1];
  // The prop thrown again next once none is dormant, and the fraction of a prop owed
  next = 0;
  owed = 0;
  // Throws given up, the prop too light to get there through the air
  missed = 0;
  generator = mersenne(0);

  constructor(props: PropLauncherProps) {
    super(PropLauncherComponent.componentName);
    this.assign(props);
  }

  recreate(props: PropLauncherProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.field = '';
    this.kind = 0;
    this.rate = 0;
    this.speed = 0;
    this.spread = 0;
    this.size = [1, 1];
    this.next = 0;
    this.owed = 0;
    this.missed = 0;
    this.generator = mersenne(0);
  }

  private assign(props: PropLauncherProps): void {
    this.field = props.field;
    this.kind = props.kind;
    this.rate = props.rate;
    this.speed = props.speed;
    this.spread = props.spread;
    this.size = [props.size[0], props.size[1]];
    this.generator = mersenne(props.seed);
  }
}
