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
 * A volume a move's hits land in, as its character's data gives it, metres, placed by `offset`
 * and turned by `rotation` in the frame of the caster's root (`known`), or of something the data
 * does not name (not `known`: placed on the caster's root all the same). A box spans `size` about
 * its place; a cylinder stands on its place `height` tall, between `inner` and `radius` round,
 * the sector of it `angle` degrees wide about its forward (+z) when given; a sphere is `radius`
 * round about its place.
 */
export type CastHitShape = {
  known: boolean;
  offset: Physics.Vec3;
  rotation: [number, number, number, number];
} & (
  | { shape: 'box'; size: Physics.Vec3 }
  | { shape: 'cylinder'; radius: number; inner: number; height: number; angle?: number }
  | { shape: 'sphere'; radius: number }
);

/**
 * What a cast does to the world around it (SI units, metres). What the bodies and blades do by
 * their momentum — sweep, impact — MotionEffectSystem deals, to the air and the props alike; the
 * body forces — kick, field — ForceFieldSystem: a kick at once, a field as a
 * force field of its own (ForceFieldComponent) that lasts the effect's seconds, however the cast
 * goes on. A body force reaches every prop in its area, characters excepted:
 * - `sweep`: the caster's weapon blade sweeps: it leaves the air it goes through `share` of its
 *   speed, up to the momentum the weapon has, and carries what it hits on at `transfer` of its
 *   speed, lifting it at `lift` m/s;
 * - `impact`: once, the move hits the ground at `center` with the energy of a move of coefficient
 *   `scale` (the move's own, from its data: a slam's far above a plain attack's), which sets how
 *   far and how fast the air runs out along the ground;
 * - `kick`: once, everything within the area gains `velocity`, scattered about it by up to
 *   `spread` of its speed, each its own way; a `ballistic` kick carries what it lifts clear of
 *   the air, on its velocity and gravity alone, until it lands or a field takes it;
 * - `field`: from `delay` seconds on, for the effect's seconds, everything within the area is
 *   accelerated by `law`, and its motion dies away at `rate` per second; the field is laid `at`
 *   metres over the center (the area's foot unless given), where a radial law has its source.
 *   Fields add up: a cast that both draws and lifts lays two.
 * - `hitArea`: the volumes the move's hits land in by its data (CastHitShape), which nothing
 *   deals: they are drawn when asked (StrikeViewSystem), beside what the blade really sweeps.
 * A sweep is as heavy as its `tier`, an impact as its caster (MotionSourceComponent's gains).
 */
export type CastEffect =
  | { kind: 'sweep'; tier: MoveTier; share: number; transfer: number; lift: number }
  | { kind: 'impact'; center: CastCenter; scale: number }
  | {
      kind: 'kick';
      area: CastArea;
      velocity: Physics.Vec3;
      spread?: number;
      ballistic?: boolean;
    }
  | {
      kind: 'field';
      area: CastArea;
      at?: number;
      law: Physics.Field.Law;
      rate: number;
      delay?: number;
    }
  | { kind: 'hitArea'; shapes: CastHitShape[] };

/**
 * An effect of a cast going on: for how long it was opened (seconds; Infinity for one its cast
 * ends), and whether a one-off effect has been dealt (a force field laid counts as dealt).
 */
export interface CastMove {
  effect: CastEffect;
  seconds: number;
  dealt: boolean;
}

/**
 * The effects of a character's casts going on now. A combat hook opens each as a state of the
 * cast (CombatAction `effect`) and its end takes it away; a force field it laid stays for its own
 * time.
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
