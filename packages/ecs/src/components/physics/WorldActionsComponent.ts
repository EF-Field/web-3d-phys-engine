import type { Physics } from '@physics';
import { Component } from '../../core/ecs/Component';
import type { MoveTier } from '../combat/CastEffectsComponent';
import type { AirWaveProps } from './AirWaveComponent';

// The latest dealt actions kept for their readers
const KEPT = 256;

/**
 * What the casts do to the world at once, shapes in world units, the rest in SI; each read once
 * by whatever it moves, by its `serial`:
 * - `push`: the air within the shape takes `impulse` N·s (a blade sweeping through it, a body
 *   walking through it);
 * - `blast`: the air within the cylinder takes `impulse` N·s outward from its axis, along the
 *   ground: the air there set moving at `speed` m/s;
 * - `kick`: every mass within the shape, the air and the props alike, gains `velocity`,
 *   scattered about it by up to `spread` of its speed; a `ballistic` one carries what it lifts
 *   clear of the air, on its velocity and gravity alone; a `jolt` is the ground's (KickJolt);
 * - `sweep`: a blade's sweep of the strike `strike`, from its two ends a frame ago (`before`:
 *   from, then to) to `from`–`to`, `radius` thick, over `dt` seconds, of a move of `tier`: what
 *   it hits it strikes as the level of physics there has it; `mass` kg is how heavy the blade
 *   strikes: its weapon's mass times its wielder's gains for the move (none without a wielder);
 * - `vortex`: a blade shed a vortex loop through `loop`'s corners in turn (world units), of
 *   `circulation` m²/s right-handed about that way round and a core `core` m thick: the air's
 *   rotation finer than any grid of it, for what moves in the air at that scale to take up;
 * - `airWave`: a sweep that ended threw off an air wave (`wave`), its arc about `anchor` (world
 *   units), for whatever flies air waves to take up (AirWaveSystem); none is thrown without it.
 * A kick is a body force given at once: like gravity's, they reach every mass within,
 * whatever lies around it. What a cast holds on a place for a while is a force field entity
 * (ForceFieldComponent), not an action.
 */
export type DealtAction = { serial: number } & (
  | { kind: 'push'; shape: Physics.Volume.Shape; impulse: Physics.Vec3 }
  | { kind: 'blast'; shape: Physics.Volume.Cylinder; impulse: number; speed: number }
  | {
      kind: 'kick';
      shape: Physics.Volume.Shape;
      velocity: Physics.Vec3;
      spread: number;
      ballistic: boolean;
      jolt?: KickJolt;
    }
  | {
      kind: 'sweep';
      strike: number;
      mass: number;
      tier: MoveTier;
      before: [number, number, number, number, number, number];
      from: Physics.Vec3;
      to: Physics.Vec3;
      radius: number;
      dt: number;
    }
  | {
      kind: 'vortex';
      loop: [Physics.Vec3, Physics.Vec3, Physics.Vec3, Physics.Vec3];
      circulation: number;
      core: number;
    }
  | { kind: 'airWave'; anchor: Physics.Vec3; wave: AirWaveProps }
);

/**
 * A kick the ground gives what lies on it (an impact jolting it), its shape a cylinder over the
 * ground: what rests there gains `velocity` at the cylinder's axis, falling linearly to none at
 * its rim, turned away from the axis by `outward` of it; what flies over it and the air take none.
 */
export interface KickJolt {
  outward: number;
}

/**
 * What the characters' casts and moves do to the world at once, on the scene's entity (one per
 * world): ForceFieldSystem and MotionEffectSystem add to `dealt`, numbering each by `serial` (the
 * last one given), and keep only the latest; `sweeping` lists the sweep strikes going on.
 * Whatever they move — the air, the loose props — reads them. `unit` is the world units a metre
 * takes.
 */
export class WorldActionsComponent extends Component {
  static componentName = 'WorldActions';

  unit = 1;
  dealt: DealtAction[] = [];
  serial = 0;
  sweeping: number[] = [];

  constructor() {
    super(WorldActionsComponent.componentName);
  }

  recreate(): void {
    this.reset();
  }

  reset(): void {
    super.reset();
    this.unit = 1;
    // The serial only ever grows: a reader keeps the last serial it took of this component,
    // which a pool may hand out again
    this.dealt = [];
    this.sweeping = [];
  }
}

/** The actions of `actions` dealt after serial `taken`. */
export function dealtSince(actions: WorldActionsComponent, taken: number): DealtAction[] {
  const { dealt } = actions;
  let first = dealt.length;
  while (first > 0 && dealt[first - 1].serial > taken) first--;
  return dealt.slice(first);
}

/** Deals `action` to the world: numbers it, keeps it with the latest. */
export function dealAction(actions: WorldActionsComponent, action: Dealt): void {
  actions.dealt.push({ ...action, serial: ++actions.serial } as DealtAction);
  if (actions.dealt.length > KEPT) actions.dealt.splice(0, actions.dealt.length - KEPT);
}

/** A dealt action before it is numbered. */
export type Dealt = DealtAction extends infer A
  ? A extends DealtAction
    ? Omit<A, 'serial'>
    : never
  : never;
