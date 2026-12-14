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
 * The volumes a move's hits land in (CastHitShape, their places all taken as `known`), placed
 * about where the cast centers and turned as the caster faces.
 */
export interface CastVolumes {
  center: CastCenter;
  shapes: CastHitShape[];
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
 *   speed, up to the momentum the weapon has, and strikes what it hits as the level of physics
 *   there has it (SimplePhysicsConfig by its `tier`, or the blade's mass); with an `aim` (a unit direction in the caster's frame: the
 *   way the move's hit volumes reach) it throws an air wave that way as it ends;
 * - `impact`: once, the caster's body hits the ground at `center` with the kinetic energy of
 *   its fall, which sets how far and how fast the air runs out along the ground; a `slam` (a hit
 *   the move's data puts on the ground) hits the ground under `center` instead, with the energy
 *   `slam` times that of a plunging attack from the top of the caster's jump;
 * - `kick`: once, everything within the area (or the hit volumes) gains `velocity`, scattered about it by up to
 *   `spread` of its speed, each its own way; a `ballistic` kick carries what it lifts clear of
 *   the air, on its velocity and gravity alone, until it lands or a field takes it;
 * - `field`: from `delay` seconds on, for the effect's seconds, everything within the area is
 *   accelerated by `law`, and its motion dies away at `rate` per second; the field is laid `at`
 *   metres over the center (the area's foot unless given), where a radial law has its source.
 *   Fields add up: a cast that both draws and lifts lays two.
 * - `heat`: for the effect's seconds, the area (or the hit volumes) is filled with matter held
 *   at `temperature` K, which every carrier of heat in it exchanges heat with through its
 *   surface, `conductance` W per m² per K: laid as heat of its own (HeatFieldComponent), however
 *   the cast goes on.
 * - `hitArea`: the volumes the move's hits land in by its data (CastHitShape), which nothing
 *   deals: they are drawn when asked (StrikeViewSystem), beside what the blade really sweeps.
 * A sweep is as heavy as its `tier`, an impact as its caster (MotionSourceComponent's gains).
 */
export type CastEffect =
  | {
      kind: 'sweep';
      tier: MoveTier;
      share: number;
      aim?: Physics.Vec3;
    }
  | { kind: 'impact'; center: CastCenter; slam?: number }
  | {
      kind: 'kick';
      area: CastArea | CastVolumes;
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
  | {
      kind: 'heat';
      area: CastArea | CastVolumes;
      temperature: number;
      conductance: number;
      seconds: number;
    }
  | { kind: 'hitArea'; shapes: CastHitShape[] };

/**
 * What a sweep has gathered for the air wave it throws off as it ends, metres: the points its
 * blade's middle went through, the blade's fastest speed (m/s) and its half width.
 */
export interface AirWaveCharge {
  path: number[];
  speed: number;
  radius: number;
}

/**
 * An effect of a cast going on: for how long it was opened (seconds; Infinity for one its cast
 * ends), whether a one-off effect has been dealt (a force field laid counts as dealt), and for
 * a sweep the air wave it has gathered so far, the number its strike goes by for what reads it
 * (once it has one), the momentum (N·s) it has given the air and the vortex entity it sheds onto
 * (its id, once it has shed one).
 */
export interface CastMove {
  effect: CastEffect;
  seconds: number;
  dealt: boolean;
  wave?: AirWaveCharge;
  strike?: number;
  given?: number;
  vortex?: string;
}

/**
 * The effects of a character's casts going on now. A combat hook opens each as a state of the
 * cast (CombatAction `effect`) and its end takes it away, into `ended` — what ended since
 * MotionEffectSystem last took them (a sweep's end throws its air wave); a force field it laid
 * stays for its own time.
 */
export class CastEffectsComponent extends Component {
  static componentName = 'CastEffects';

  active: CastMove[] = [];
  ended: CastMove[] = [];

  constructor() {
    super(CastEffectsComponent.componentName);
  }

  recreate(): void {
    this.reset();
  }

  reset(): void {
    super.reset();
    this.active = [];
    this.ended = [];
  }
}
