import { Physics } from '@physics';
import { Component } from '../../core/ecs/Component';

/** What a wave runs through: the ground (throwing what rests on it) or the air (blowing it out). */
export type WaveMedium = 'ground' | 'air';

export interface WaveProps {
  medium: WaveMedium;
  // J: what set it off gave it
  energy: number;
  // m/s: how fast its front runs out
  speed: number;
  // How its medium moves in it as it runs (Physics.Wave)
  law: Physics.Wave.Law;
  // m: how far its front runs before its medium is still (Physics.Wave.reach)
  reach: number;
}

/**
 * A wave running out from where something set it off, through the ground or the air, an entity
 * of its own (createWaveEntity) at that point: its front runs out at `speed`, its medium there
 * moving as Physics.Wave.speedAt says at the distance it has run, until it has run `reach`.
 * WaveSystem runs it on and removes it then; what it moves reads it where its front is.
 */
export class WaveComponent extends Component {
  static componentName = 'Wave';

  medium: WaveMedium = 'ground';
  energy = 0;
  speed = 0;
  law: Physics.Wave.Law = { density: 0, width: 0, attenuation: 0 };
  reach = 0;
  // Seconds since it set off
  age = 0;

  constructor(props: WaveProps) {
    super(WaveComponent.componentName);
    this.assign(props);
  }

  recreate(props: WaveProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.medium = 'ground';
    this.energy = 0;
    this.speed = 0;
    this.law = { density: 0, width: 0, attenuation: 0 };
    this.reach = 0;
    this.age = 0;
  }

  private assign(props: WaveProps): void {
    this.medium = props.medium;
    this.energy = props.energy;
    this.speed = props.speed;
    this.law = { ...props.law };
    this.reach = props.reach;
  }
}

/** m: how far a wave's front has run. */
export function waveFront(wave: WaveComponent): number {
  return wave.speed * wave.age;
}

/** m/s its medium moves at where a wave's front is now. */
export function waveSpeed(wave: WaveComponent): number {
  return Physics.Wave.speedAt(wave.energy, waveFront(wave), wave.law);
}
