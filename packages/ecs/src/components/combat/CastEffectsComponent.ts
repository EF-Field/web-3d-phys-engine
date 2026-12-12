import type { Physics } from '@physics';
import { Component } from '../../core/ecs/Component';

/** How heavy a move is: an attack's, a skill's or an ultimate's. */
export type MoveTier = 'attack' | 'skill' | 'ultimate';

/**
 * Where a cast's effect centers: on the caster, on the entity its cast spawned last (where the
 * skill was released), or on the first target its cast keeps under a context name
 * (SkillSpawnsComponent.context: where a skill lands).
 */
export type CastCenter = 'caster' | 'spawned' | { context: string };

/**
 * The place a cast's effect fills, metres: an upright cylinder `radius` around and `height`
 * tall, standing `above` metres over the center.
 */
export interface CastArea {
  center: CastCenter;
  radius: number;
  height: number;
  above: number;
}

/**
 * What a cast does to the world around it while it lasts (CastEffectSystem places it, and the air
 * and the loose props each take what concerns them; SI units, metres):
 * - `sweep`: the caster's weapon blade sweeps: it leaves the air it goes through `share` of its
 *   speed, up to the momentum the weapon has, and carries what it hits on at `transfer` of its
 *   speed, lifting it at `lift` m/s;
 * - `blast`: once, an impact on the ground at `center` sets the air within `radius` (a
 *   hemisphere of it) moving outward at `speed`;
 * - `landing`: once, the caster lands, `share` of the kinetic energy it comes down with setting
 *   the air within `radius` moving outward;
 * - `kick`: once, everything within the area, the air and what is in it alike, gains `velocity`;
 * - `accelerate`: everything within the area gains `acceleration` m/s²;
 * - `damp`: the motion of everything within the area dies away at `rate` per second;
 * - `draw`: everything within the area is drawn in toward its axis at `speed` m/s.
 * A sweep, a blast and a landing are as heavy as their `tier` (MotionSourceComponent's gains).
 */
export type CastEffect =
  | { kind: 'sweep'; tier: MoveTier; share: number; transfer: number; lift: number }
  | { kind: 'blast'; tier: MoveTier; center: CastCenter; radius: number; speed: number }
  | { kind: 'landing'; tier: MoveTier; radius: number; share: number }
  | { kind: 'kick'; area: CastArea; velocity: Physics.Vec3 }
  | { kind: 'accelerate'; area: CastArea; acceleration: Physics.Vec3 }
  | { kind: 'damp'; area: CastArea; rate: number }
  | { kind: 'draw'; area: CastArea; speed: number };

/**
 * An effect of a cast going on: for how long it was opened (seconds; Infinity for one its cast
 * ends), and whether a one-off effect has been dealt.
 */
export interface CastMove {
  effect: CastEffect;
  seconds: number;
  dealt: boolean;
}

/**
 * The effects of a character's casts going on now. A combat hook opens each as a state of the
 * cast (CombatAction `effect`) and its end takes it away; CastEffectSystem places them.
 */
export class CastEffectsComponent extends Component {
  static componentName = 'CastEffects';

  active: CastMove[] = [];

  constructor() {
    super(CastEffectsComponent.componentName);
  }

  recreate(): void {
    this.reset();
  }

  reset(): void {
    super.reset();
    this.active = [];
  }
}
