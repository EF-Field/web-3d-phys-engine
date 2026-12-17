import type { Physics } from '@physics';
import { Component } from '../../core/ecs/Component';
import type { WorldEffect } from '../../entities/areaEffects/worldEffect';
import type { KickAway } from '../physics/WorldActionsComponent';

/** How heavy a move is: an attack's, a skill's or an ultimate's. */
export type MoveTier = 'attack' | 'skill' | 'ultimate';

/**
 * Where a cast's effect centers: on the caster, on the entity its cast spawned last (where the
 * skill was released), on the first target its cast keeps under a context name
 * (SkillSpawnsComponent.context: where a skill lands), or at a place in the caster's frame (its
 * root's, metres).
 */
export type CastCenter = 'caster' | 'spawned' | { context: string } | { onCaster: Physics.Vec3 };

/**
 * An impulse's throw of each thing to one place (KickLob), by where that is from its cast.
 */
export interface CastLob {
  to: CastCenter;
  rise: number;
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

/** The space a move's hits land in, in the frame of its caster's root (metres). */
export function hitVolumes(shapes: readonly CastHitShape[]): Physics.Volume.Compound {
  return {
    kind: 'compound',
    at: [0, 0, 0],
    rotation: [0, 0, 0, 1],
    parts: shapes.map((shape) => ({
      at: shape.offset,
      rotation: shape.rotation,
      solid: solidOf(shape),
    })),
  };
}

function solidOf(shape: CastHitShape): Physics.Volume.Solid {
  switch (shape.shape) {
    case 'box':
      return { kind: 'box', size: shape.size };
    case 'cylinder': {
      const { radius, inner, height, angle } = shape;
      return {
        kind: 'sector',
        radius,
        inner,
        height,
        angle: angle === undefined ? undefined : (angle * Math.PI) / 180,
      };
    }
    case 'sphere':
      return { kind: 'ball', radius: shape.radius };
  }
}

/**
 * The energy of a cast's blast by its caster (MotionSourceComponent): of its body's fall as it
 * hits the ground, or `times` that of its plunging attack from the top of its jump, by its gain
 * for the move's `tier` when given. Either by its impact gain.
 */
export type CastEnergy = { of: 'fall' } | { of: 'plunge'; times: number; tier?: MoveTier };

/**
 * A world effect as a cast gives it: a blast's energy may be its caster's (and goes into the
 * ground by its caster's share when none is given), an impulse's throw may be to a place of the
 * cast.
 */
export type CastWorldEffect =
  | Exclude<WorldEffect, { kind: 'blast' | 'impulse' }>
  | { kind: 'blast'; energy: number | CastEnergy; ground?: number }
  | (Omit<Extract<WorldEffect, { kind: 'impulse' }>, 'velocity'> & {
      velocity: Physics.Vec3 | CastLob | Omit<KickAway, 'from'>;
    });

/**
 * What a cast does to the world around it:
 * - `lay`: once, a physical effect (WorldEffect) is laid where the cast centers, `above` metres
 *   over it, turned as the caster faces, and is an entity of its own from then on, however the
 *   cast goes on (CastEffectSystem). With `ground`, it is laid on the ground found no further
 *   than that many metres under the center, and not at all over none;
 * - `sweep`: the caster's weapon blade sweeps (MotionEffectSystem): it leaves the air it goes
 *   through `share` of its speed, up to the momentum the weapon has, and strikes what it hits as
 *   the level of physics there has it (SimplePhysicsConfig by its `tier`, or the blade's mass);
 *   with an `aim` (a unit direction in the caster's frame: the way the move's hit volumes reach)
 *   it throws an air wave that way as it ends;
 * - `hitArea`: the volumes the move's hits land in by its data (CastHitShape), which nothing
 *   deals: they are drawn when asked (StrikeViewSystem), beside what the blade really sweeps.
 */
export type CastEffect =
  | {
      kind: 'lay';
      center: CastCenter;
      above?: number;
      ground?: number;
      effect: CastWorldEffect;
    }
  | {
      kind: 'sweep';
      tier: MoveTier;
      share: number;
      aim?: Physics.Vec3;
    }
  | { kind: 'hitArea'; shapes: CastHitShape[] };

/**
 * What a sweep has gathered for the air blade it throws off as it ends, metres: the points its
 * blade's middle went through.
 */
export interface AirWaveCharge {
  path: number[];
}

/**
 * An effect of a cast going on: for how long it was opened (seconds; Infinity for one its cast
 * ends), whether it has been dealt (laid in the world, or drawn), and for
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
 * MotionEffectSystem last took them (a sweep's end throws its air wave); what it laid in the
 * world stays for its own time.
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
