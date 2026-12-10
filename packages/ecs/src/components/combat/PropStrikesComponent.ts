import { Component } from '../../core/ecs/Component';

/**
 * What a strike of a cast does to the loose props (the prop simulation, PropWorldSystem):
 * - `pull`: once, every prop within `radius` metres of the center is thrown toward it, landing
 *   `share` of the way in after `flight` seconds; the center is the caster's, or that of the
 *   entity the cast spawned last (where the skill was released);
 * - `sweep`: while the strike lasts, the caster's weapon blade hits what it passes through
 *   (WeaponBladeComponent), each prop at most once, carrying it along at `transfer` times the
 *   blade's speed there and lifting it `lift` metres a second;
 * - `blast`: once, when the center lies on the ground, a wave of air runs out from the center at `speed` metres a second, the air
 *   behind its front rushing outward at `peak` metres a second while the front is within
 *   `width` metres of the center and falling off as one over the distance beyond (a blast's
 *   pressure spreading over a growing hemisphere), dying away `width` metres behind the front;
 *   the wave ends `reach` metres out. It outlives the strike.
 */
export type StrikeEffect =
  | { kind: 'pull'; radius: number; share: number; flight: number; center: StrikeCenter }
  | { kind: 'sweep'; transfer: number; lift: number }
  | {
      kind: 'blast';
      speed: number;
      peak: number;
      width: number;
      reach: number;
      center: StrikeCenter;
    };

/**
 * Where a strike centers: on the caster, on the entity its cast spawned last, or on the first
 * target its cast keeps under a context name (SkillSpawnsComponent.context: where a skill lands).
 */
export type StrikeCenter = 'caster' | 'spawned' | { context: string };

/**
 * A strike going on: its effect, and whether a one-off effect has been dealt. What a sweep has
 * hit is the prop simulation's to remember.
 */
export interface PropStrike {
  effect: StrikeEffect;
  dealt: boolean;
}

/**
 * The strikes of a character's casts going on now. A combat hook opens each as a state of the
 * cast (CombatAction `strike`) and its end takes it away; PropActionSystem deals them.
 */
export class PropStrikesComponent extends Component {
  static componentName = 'PropStrikes';

  active: PropStrike[] = [];

  constructor() {
    super(PropStrikesComponent.componentName);
  }

  recreate(): void {
    this.reset();
  }

  reset(): void {
    super.reset();
    this.active = [];
  }
}
