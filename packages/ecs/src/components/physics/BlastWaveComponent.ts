import { Component } from '../../core/ecs/Component';

export interface BlastWaveProps {
  // m: how wide its front is
  radius: number;
  // m/s: its air's speed at its front as it set off
  peak: number;
  // m/s: how fast its front runs out along the ground
  speed: number;
  // m: how far its front runs before its air is still
  reach: number;
}

/**
 * The wave a blast sets running out along the ground from where it went off, an entity of its
 * own (createBlastWaveEntity) at that point: its front runs out at `speed`, its air there `peak`
 * fast at first and falling as `radius` over the distance it has run, until it has run `reach`.
 * BlastWaveSystem ages it and removes it then.
 */
export class BlastWaveComponent extends Component {
  static componentName = 'BlastWave';

  radius = 0;
  peak = 0;
  speed = 0;
  reach = 0;
  // Seconds since it set off
  age = 0;

  constructor(props: BlastWaveProps) {
    super(BlastWaveComponent.componentName);
    this.assign(props);
  }

  recreate(props: BlastWaveProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.radius = 0;
    this.peak = 0;
    this.speed = 0;
    this.reach = 0;
    this.age = 0;
  }

  private assign(props: BlastWaveProps): void {
    this.radius = props.radius;
    this.peak = props.peak;
    this.speed = props.speed;
    this.reach = props.reach;
  }
}

/** m: how far a blast wave's front has run. */
export function blastFront(wave: BlastWaveComponent): number {
  return wave.speed * wave.age;
}

/** Whether a blast wave's front has run past its reach, its air still behind it. */
export function blastSpent(wave: BlastWaveComponent): boolean {
  return blastFront(wave) - wave.radius >= wave.reach;
}
