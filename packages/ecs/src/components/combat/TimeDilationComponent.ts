import { Component } from '../../core/ecs/Component';

/**
 * Where a time dilation acts: on every host's time (`global`; the caster's own too unless it
 * `sparesCaster`), or on the caster's own (`self`).
 */
export type TimeDilationLayer = 'global' | 'self';

/**
 * One time dilation on a skill's timeline (TimeDilationAction, HitStopAction): from `start`
 * seconds into the cast, time runs at `curve` of the instance's elapsed time over its
 * `duration`, clamped to [0, 1], for `duration` seconds of undilated time, or, when it
 * `finishesWithAction`, for as long as the cast stays before `end`.
 */
export interface TimeDilationWindow {
  start: number;
  end: number;
  duration: number;
  curve: (progress: number) => number;
  layer: TimeDilationLayer;
  sparesCaster: boolean;
  finishesWithAction: boolean;
}

/** A dilation started: its window, the cast it started in, its undilated age, when it began. */
export interface TimeDilationInstance {
  window: TimeDilationWindow;
  cast: number;
  elapsed: number;
  started: number;
}

export interface TimeDilationComponentProps {
  // By skill id, the dilations on its timeline
  bySkill: ReadonlyMap<string, readonly TimeDilationWindow[]>;
}

/**
 * The time dilations a host's skills set off (TimeDilationSystem) and the scale its time runs
 * at this frame, theirs and every other host's global ones together (`scale`, read through
 * entityTimeScale by what advances the host's clocks: its animation, its spawned entities, its
 * free-running effects).
 */
export class TimeDilationComponent extends Component {
  static componentName = 'TimeDilation';

  bySkill: ReadonlyMap<string, readonly TimeDilationWindow[]> = new Map();
  instances: TimeDilationInstance[] = [];
  // The cast and the time into it the timeline was last read at
  readCast = 0;
  readElapsed = 0;
  scale = 1;

  constructor(props: TimeDilationComponentProps) {
    super(TimeDilationComponent.componentName);
    this.bySkill = props.bySkill;
  }

  recreate(props: TimeDilationComponentProps): void {
    this.reset();
    this.bySkill = props.bySkill;
  }

  reset(): void {
    super.reset();
    this.bySkill = new Map();
    this.instances = [];
    this.readCast = 0;
    this.readElapsed = 0;
    this.scale = 1;
  }
}
