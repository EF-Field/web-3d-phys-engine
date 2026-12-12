import { Component } from '../../core/ecs/Component';
import type { MoveTier } from './CastEffectsComponent';

/**
 * How many times harder than real ones a character's moves push, dimensionless factors: a
 * sweep's momentum (its share and the weapon momentum that bounds it) takes `strike` and its
 * move's `tier` factor on top, an impact gives the world its kinetic energy times `impact`, the
 * ground `ground` of it and the air the rest;
 * the air wave a sweep throws off carries the air its blade swept times the same factors, and
 * turns back off the ground at `rebound` of its speed into it (an air wave has no restitution of its
 * own to measure). Its own motion through the air is its drag and takes none.
 */
export interface MotionGain {
  strike: number;
  impact: number;
  tier: Record<MoveTier, number>;
  rebound: number;
  ground: number;
}

/** The gain that leaves every move as real as its model. */
export function realMotionGain(): MotionGain {
  return {
    strike: 1,
    impact: 1,
    tier: { attack: 1, skill: 1, ultimate: 1 },
    rebound: 0,
    ground: 0.5,
  };
}

export interface MotionSourceProps {
  // kg, m³ and m (standing) of the character, kg of the weapon it wields, m it jumps (the fall
  // of the plunging attack a slam is weighed against)
  mass: number;
  volume: number;
  height: number;
  weaponMass: number;
  jumpHeight: number;
  gain: MotionGain;
}

/**
 * A character as what moves: its mass, volume and height (the air it walks through it carries
 * along), its weapon's mass, and how many times harder than real ones its moves push
 * (MotionEffectSystem).
 */
export class MotionSourceComponent extends Component {
  static componentName = 'MotionSource';

  mass = 0;
  volume = 0;
  height = 0;
  weaponMass = 0;
  jumpHeight = 0;
  gain: MotionGain = realMotionGain();
  // MotionEffectSystem's record of the body's motion, metres: where it was last frame (once
  // `placed`) and the height it last rose to
  readonly previous = new Float32Array(3);
  placed = false;
  fallFrom = 0;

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
    this.jumpHeight = 0;
    this.gain = realMotionGain();
    this.previous.fill(0);
    this.placed = false;
    this.fallFrom = 0;
  }

  private assign(props: MotionSourceProps): void {
    this.mass = props.mass;
    this.volume = props.volume;
    this.height = props.height;
    this.weaponMass = props.weaponMass;
    this.jumpHeight = props.jumpHeight;
    this.gain = { ...props.gain, tier: { ...props.gain.tier } };
  }
}
