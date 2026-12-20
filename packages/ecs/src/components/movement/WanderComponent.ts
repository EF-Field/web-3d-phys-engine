import { Component } from '../../core/ecs/Component';
import type { OnceMove } from './FlinchComponent';

/** A move it does between walks, and where that takes it: its own frame and model units, +z ahead. */
export interface WanderAct extends OnceMove {
  travel: readonly [x: number, z: number];
}

export interface WanderProps {
  // World x / z it keeps about, and how far from there it goes, world units
  home: readonly [number, number];
  radius: number;
  // Seconds it stands between two walks, least and most
  rest: readonly [number, number];
  // 0 to 1: the share of its ways it runs, of those long enough to; none by default
  runs?: number;
  // What it does between walks, one at random; nothing by default
  acts?: readonly WanderAct[];
}

/** A character that goes about on its own (WanderSystem writes its MoveIntentComponent). */
export class WanderComponent extends Component {
  static componentName = 'Wander';

  home: readonly [number, number] = [0, 0];
  radius = 0;
  rest: readonly [number, number] = [1, 3];
  runs = 0;
  acts: readonly WanderAct[] = [];
  // Whether it did one since its last walk
  acted = false;
  // World x / z it goes to; undefined while it stands
  goal: [number, number] | undefined = undefined;
  // and how
  gait: 'walk' | 'run' = 'walk';
  // Seconds left of what it does: standing, or getting to its goal; undefined before its first pause
  left: number | undefined = undefined;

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
    this.acts = [];
    this.acted = false;
    this.left = undefined;
  }

  /** Stops it where it is for `seconds`. */
  stand(seconds: number): void {
    this.goal = undefined;
    this.left = seconds;
  }

  /** Seconds it stands this time, by `random` in [0, 1). */
  pause(random: () => number): number {
    const [least, most] = this.rest;
    return least + random() * (most - least);
  }

  private assign({ home, radius, rest, runs = 0, acts = [] }: WanderProps): void {
    this.home = [home[0], home[1]];
    this.radius = radius;
    this.rest = [rest[0], rest[1]];
    this.runs = runs;
    this.acts = acts;
  }
}
