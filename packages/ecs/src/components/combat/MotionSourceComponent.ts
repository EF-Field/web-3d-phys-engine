import { Component } from '../../core/ecs/Component';
import type { MoveTier } from './CastEffectsComponent';

/**
 * How many times harder than real ones a character's moves push, dimensionless factors: a
 * sweep's momentum (its share and the weapon momentum that bounds it) takes `strike`, a landing's
 * or an impact's energy takes `impact`, and either takes its move's `tier` factor on top. Its own
 * motion through the air is its drag and takes none.
 */
export interface MotionGain {
  strike: number;
  impact: number;
  tier: Record<MoveTier, number>;
}

/** The gain that leaves every move as real as its model. */
export function realMotionGain(): MotionGain {
  return { strike: 1, impact: 1, tier: { attack: 1, skill: 1, ultimate: 1 } };
}

export interface MotionSourceProps {
  // kg, m³ and m (standing) of the character, kg of the weapon it wields
  mass: number;
  volume: number;
  height: number;
  weaponMass: number;
  gain: MotionGain;
}

/**
 * A character as what moves: its mass, volume and height (the air it walks through it carries
 * along), its weapon's mass, and how many times harder than real ones its moves push
 * (CastEffectSystem).
 */
export class MotionSourceComponent extends Component {
  static componentName = 'MotionSource';

  mass = 0;
  volume = 0;
  height = 0;
  weaponMass = 0;
  gain: MotionGain = realMotionGain();

  constructor(props: MotionSourceProps) {
    super(MotionSourceComponent.componentName);
    this.assign(props);
  }

  recreate(props: MotionSourceProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.mass = 0;
    this.volume = 0;
    this.height = 0;
    this.weaponMass = 0;
    this.gain = realMotionGain();
  }

  private assign(props: MotionSourceProps): void {
    this.mass = props.mass;
    this.volume = props.volume;
    this.height = props.height;
    this.weaponMass = props.weaponMass;
    this.gain = { ...props.gain, tier: { ...props.gain.tier } };
  }
}
