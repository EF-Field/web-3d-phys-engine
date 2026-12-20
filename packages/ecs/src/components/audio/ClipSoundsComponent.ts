import type { SoundBank } from '../../audio/SoundBank';
import { Component } from '../../core/ecs/Component';

export interface ClipSoundsProps {
  bank: SoundBank;
  functions: readonly string[];
}

/**
 * The sounds an entity's clips make: the AnimationEvents of `functions` name, in their string,
 * events of the bank, or triggers of its own the entity has a voice for (SpeakerComponent).
 */
export class ClipSoundsComponent extends Component {
  static componentName = 'ClipSounds';

  bank!: SoundBank;
  functions: readonly string[] = [];

  constructor(props: ClipSoundsProps) {
    super(ClipSoundsComponent.componentName);
    this.assign(props);
  }

  recreate(props: ClipSoundsProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.functions = [];
  }

  private assign({ bank, functions }: ClipSoundsProps): void {
    this.bank = bank;
    this.functions = functions;
  }
}
