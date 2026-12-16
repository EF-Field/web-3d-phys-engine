import { Component } from '../../core/ecs/Component';

export interface WanderProps {
  // World x / z it keeps about, and how far from there it goes, world units
  home: readonly [number, number];
  radius: number;
  // Seconds it stands between two walks, least and most
  rest: readonly [number, number];
  // 0 to 1: the share of its ways it runs, of those long enough to; none by default
  runs?: number;
}

/** A character that goes about on its own (WanderSystem writes its MoveIntentComponent). */
export class WanderComponent extends Component {
  static componentName = 'Wander';

  home: readonly [number, number] = [0, 0];
  radius = 0;
  rest: readonly [number, number] = [1, 3];
  runs = 0;
  // World x / z it goes to; undefined while it stands
  goal: [number, number] | undefined = undefined;
  // and how
  gait: 'walk' | 'run' = 'walk';
  // Seconds left of what it does: standing, or getting to its goal
  left = 0;

  constructor(props: WanderProps) {
    super(WanderComponent.componentName);
    this.assign(props);
  }

  recreate(props: WanderProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.goal = undefined;
    this.gait = 'walk';
    this.left = 0;
  }

  private assign({ home, radius, rest, runs = 0 }: WanderProps): void {
    this.home = [home[0], home[1]];
    this.radius = radius;
    this.rest = [rest[0], rest[1]];
    this.runs = runs;
    this.left = rest[0] + Math.random() * (rest[1] - rest[0]);
  }
}
