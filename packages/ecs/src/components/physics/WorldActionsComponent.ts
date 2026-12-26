import type { Physics } from '@physics';
import { Component } from '../../core/ecs/Component';
import type { MoveTier } from '../combat/CastEffectsComponent';

// The latest dealt actions kept for their readers
const KEPT = 256;

/**
 * What acts on the world at one moment, shapes in world units, the rest in SI; each read once
 * by whatever it moves, by its `serial`:
 * - `push`: the air within the shape takes `impulse` N·s (a blade sweeping through it);
 * - `drag`: the air within the shape loses the share `taken` of its velocity relative to
 *   `toward`, m/s (a body going through it at that velocity): what that comes to is worked out
 *   on the velocity the air has when it takes it;
 * - `blast`: the air within the cylinder takes `impulse` N·s outward from its axis, along the
 *   ground: the air there set moving at `speed` m/s;
 * - `kick`: every mass within the shape, the air and the props alike, gains `velocity` or that
 *   of its own throw (KickLob), scattered about it by up to `spread` of its speed; a `ballistic`
 *   one carries what it lifts clear of the air, on its velocity and gravity alone; a `jolt` is the ground's (KickJolt);
 * - `sweep`: a blade's sweep of the strike `strike`, from its two ends a frame ago (`before`:
 *   from, then to) to `from`–`to`, `radius` thick, over `dt` seconds, of a move of `tier`: what
 *   it hits it strikes as the level of physics there has it; `mass` kg is how heavy the blade
 *   strikes: its weapon's mass times its wielder's gains for the move (none without a wielder);
 * - `vortex`: a blade shed a vortex loop through `loop`'s corners in turn (world units), of
 *   `circulation` m²/s right-handed about that way round and a core `core` m thick: the impulse
 *   it gives the air at once; the vortex it turns on in is an entity of its own (VortexComponent).
 * - `blow`: something of `mass` kg and `radius` (world units) at `velocity` m/s meets what breaks
 *   where its middle goes from `from` to `to` (world units, one point where it is known already):
 *   a projectile's hit;
 * - `shatter`: every body that can break with any of it in the shape does, however much it holds
 *   together under, its shards thrown apart by `energy` J/kg where that is given.
 * This is how a frame's work reaches the air and the props, not where an effect is defined: what
 * sets one off lays an entity (createWorldEffect), and its system deals what that comes to. A kick is a body force given at once: like gravity's, they reach every mass within,
 * whatever lies around it. What a cast holds on a place for a while is a force field entity
 * (ForceFieldComponent), not an action.
 */
export type DealtAction = { serial: number } & (
  | { kind: 'push'; shape: Physics.Volume.Shape; impulse: Physics.Vec3 }
  | { kind: 'drag'; shape: Physics.Volume.Shape; toward: Physics.Vec3; taken: number }
  | { kind: 'blast'; shape: Physics.Volume.Cylinder; impulse: number; speed: number }
  | {
      kind: 'kick';
      shape: Physics.Volume.Shape;
      velocity: Physics.Vec3 | KickLob | KickAway;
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
  | {
      kind: 'blow';
      from: Physics.Vec3;
      to: Physics.Vec3;
      radius: number;
      mass: number;
      velocity: Physics.Vec3;
    }
  | { kind: 'shatter'; shape: Physics.Volume.Shape; energy?: number }
);

/**
 * A kick that throws each mass to `to` (world units) against gravity alone, its arc topping
 * `rise` metres over the higher of where it is and `to` (Physics.Motion.lob).
 */
export interface KickLob {
  to: Physics.Vec3;
  rise: number;
}

/** A throw away from `from` (world units) along the ground at `away` m/s, and `up` at once. */
export interface KickAway {
  from: Physics.Vec3;
  away: number;
  up: number;
}

/**
 * A kick the ground gives what lies on it (a wave through the ground, its front passing: WaveComponent):
 * what rests within the kick's shape gains its velocity's speed, `outward` of it turned away from
 * `center` (world units) along the ground and the rest the velocity's own way; what flies over it
 * and the air take none.
 */
export interface KickJolt {
  outward: number;
  center: Physics.Vec3;
}

/**
 * What the characters' casts and moves do to the world at once, on the scene's entity (one per
 * world): MotionEffectSystem, BurstSystem and the systems of what flies add to `dealt`, numbering each by `serial` (the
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
  // The serial of the last action each reader took, by the reader's name. Kept through a reset,
  // as the serial is: a reader goes on from where it left off
  readonly taken = new Map<string, number>();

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
