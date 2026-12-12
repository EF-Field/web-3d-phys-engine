import { Component } from '../../core/ecs/Component';
import type { Vec3 } from '../../types/types';
import type { StrikeCenter } from './PropStrikesComponent';

/** How heavy a move is: an attack's, a skill's or an ultimate's. */
export type MotionTier = 'attack' | 'skill' | 'ultimate';

/**
 * What a move of a cast gives the world around it as momentum (MotionImpulseSystem works it
 * out from what moves, how heavy and how fast):
 * - `sweep`: while it lasts, the caster's weapon blade gives the air it sweeps through `share`
 *   of its own speed, up to the momentum the weapon itself has;
 * - `slam`: once, the caster lands: `share` of its kinetic energy goes out along the ground as
 *   a wave of air within `radius` metres;
 * - `blast`: once, an impact at `center` sends `energy` J out along the ground as a wave of air
 *   within `radius` metres.
 */
export type MotionEffect =
  | { kind: 'sweep'; tier: MotionTier; share: number }
  | { kind: 'slam'; tier: MotionTier; share: number; radius: number }
  | { kind: 'blast'; tier: MotionTier; energy: number; radius: number; center: StrikeCenter };

/** A move going on, and whether a one-off effect has been dealt. */
export interface MotionMove {
  effect: MotionEffect;
  dealt: boolean;
}

/**
 * How much harder than real ones a character's moves push: a sweep's momentum (its share and
 * the weapon momentum that bounds it) takes `strike`, a landing's or an impact's energy takes
 * `impact`, and either takes its move's tier's power on top. Its own motion through the air is
 * its drag and takes none.
 */
export interface MotionForce {
  strike: number;
  impact: number;
  power: Record<MotionTier, number>;
}

/** A force that leaves every move as real as its model. */
export function realMotionForce(): MotionForce {
  return { strike: 1, impact: 1, power: { attack: 1, skill: 1, ultimate: 1 } };
}

export interface MotionSourceProps {
  // kg, m³ and m (standing) of the character, kg of the weapon it wields
  mass: number;
  volume: number;
  height: number;
  weaponMass: number;
  force: MotionForce;
}

/**
 * A character as what moves: its mass, volume and height (the air it walks through it carries
 * along), its weapon's mass, and the moves of its casts going on now (a combat hook opens each as a state of the cast, CombatAction `impulse`).
 */
export class MotionSourceComponent extends Component {
  static componentName = 'MotionSource';

  mass = 0;
  volume = 0;
  height = 0;
  weaponMass = 0;
  force: MotionForce = realMotionForce();
  active: MotionMove[] = [];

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
    this.force = realMotionForce();
    this.active = [];
  }

  private assign(props: MotionSourceProps): void {
    this.mass = props.mass;
    this.volume = props.volume;
    this.height = props.height;
    this.weaponMass = props.weaponMass;
    this.force = { ...props.force, power: { ...props.force.power } };
  }
}

/**
 * Momentum given to the world this frame, lengths in world units and the impulse in N·s:
 * - `box`: the air of an axis-aligned box takes `impulse`;
 * - `ring`: the air within `radius` of `center` on the ground, `height` high, takes `impulse`
 *   outward along the ground, spread evenly around.
 */
export type MotionImpulse =
  | { shape: 'box'; center: Vec3; size: Vec3; impulse: Vec3 }
  | { shape: 'ring'; center: Vec3; radius: number; height: number; impulse: number };

/**
 * The momentum the characters' moves give the world, on the scene's entity (one per world):
 * MotionImpulseSystem adds to `records` each frame while `enabled`, and whatever carries
 * momentum (the reaction air) takes them out. `unit` is the world units a metre takes.
 */
export class MotionImpulsesComponent extends Component {
  static componentName = 'MotionImpulses';

  enabled = false;
  unit = 1;
  records: MotionImpulse[] = [];

  constructor() {
    super(MotionImpulsesComponent.componentName);
  }

  recreate(): void {
    this.reset();
  }

  reset(): void {
    super.reset();
    this.enabled = false;
    this.unit = 1;
    this.records = [];
  }
}
