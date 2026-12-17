import type { vec3 } from 'gl-matrix';
import type { Scope } from '../../../../core/spatial/Scope';
import type { Vec3 } from '../../../../types/types';
import type { ParticleRandom } from '../../../rendering/particles/random';
import type { AirSource } from '../../propAir';
import type { BoxContacts } from '../models/boxContacts';
import type { FieldRows } from '../models/fieldRows';
import type { PropFacts, PropSweep } from '../facts/facts';
import type { PropFlight } from '../models/flight';
import type { PropModels } from '../models/models';
import type { KickInput } from '../protocol';
import type { PropField, PropWorld } from '../simulation/PropWorld';

/** What a field's modules work out a call with. */
export interface PropStep {
  readonly world: PropWorld;
  readonly field: PropField;
  readonly facts: PropFacts;
  readonly models: PropModels;
  // Seconds the call takes the props on
  readonly dt: number;
  readonly random: ParticleRandom;
  readonly flight: PropFlight;
  readonly sampler: FieldRows;
  readonly contacts: BoxContacts;
  /** Writes a prop's pose as the rows hold it. */
  posed(index: number): void;
}

/**
 * One way props of a field are, or one thing they do together: lying in a heap, flying, gathered
 * in a cluster, crowding one another. A field is composed of them (FieldModules), each with the
 * columns it needs for itself, and each answers the stages of a call that concern it, for all the
 * props it holds at once. The stages, in order:
 *
 * `rest` takes in what has come to rest; `kick`, `strike`, `hold`, `takeIn`, `wind` and `shove`
 * are what acts on the props, each module answering for those it holds; `exchange` trades props
 * with the world's bodies; `move` takes them on by the call's time; `gather` settles what their
 * motion brought together.
 *
 * With no time to pass only `rest`, `kick` and `strike` run.
 */
export interface PropModule {
  rest?(step: PropStep): void;
  kick?(step: PropStep, kick: KickInput): void;
  strike?(step: PropStep, sweep: PropSweep): void;
  /** The force fields. */
  hold?(step: PropStep): void;
  /** What the force fields brought together, once every module has answered them. */
  takeIn?(step: PropStep): void;
  wind?(step: PropStep): void;
  /** A body part passing. */
  shove?(step: PropStep, wake: AirSource): void;
  exchange?(step: PropStep): void;
  move?(step: PropStep): void;
  gather?(step: PropStep): void;
  /** Between two steps of the world in one call: the fields' forces, worked out again. */
  holdOn?(facts: PropFacts, lead: number): void;
  /** The field is gone: gives back what the module holds outside it. */
  leave?(): void;
}

/** A module props are in: each prop is in one at most (PropRows.give). */
export interface PropHolder {
  // What a prop in it is to the main thread (PropState)
  readonly state: number;
  // How many are in it
  readonly size: number;
  /** A prop in it is put elsewhere. */
  release(index: number): void;
  /** A prop in it has another size from here on (PropRows.halves). */
  resized?(index: number): void;
}

/** The velocity (world units a second, into `out` at `offset`) a prop at `position` leaves with. */
export type Given = (out: Float32Array, offset: number, position: Vec3, index: number) => void;

/**
 * How props leave what held them: flying, `ballistic` ones against no drag (a ballistic kick's),
 * or each with a `body` of its own in the world.
 */
export interface Leave {
  body?: boolean;
  ballistic?: boolean;
}

/** Where a prop in free motion goes. */
export interface FreeRole {
  /**
   * Sets a prop flying from its pose at its velocity (PropRows), off ground at `ground`, turning
   * at `spin` (radians a second, three numbers) or, without one, as its leaving has it turn.
   */
  take(index: number, ground: number, ballistic?: boolean, spin?: ArrayLike<number>): void;
  /** A blow has struck a prop: no other strikes it for a moment. */
  hit(index: number): void;
  /** Visits the props flying in the cells `scope` reaches into, each with its velocity now. */
  within(scope: Scope, visit: (index: number, velocity: vec3) => void): void;
}

/** Where a prop at rest goes. */
export interface RestRole {
  /** The height of what rests at (x, z), if anything does. */
  topAt(x: number, z: number): number | undefined;
  // Nothing at rest reaches higher
  readonly crest: number;
  /** Lays a prop to rest at `position`, posed `rotation`. */
  lay(index: number, position: Vec3, rotation: ArrayLike<number>): void;
  /**
   * Lays a prop to rest over ground at `ground`, under where it is, and has it drawn on its way
   * there: falling under gravity, and moving across at `flow` (world units a second).
   */
  bring(index: number, ground: number, flow: number): void;
  /**
   * Visits what rests where a ball at `center` lies over it, from the top down while it lies
   * inside the ball, which `radius` says how big it is by then. `take` takes each out.
   */
  under(center: Vec3 | vec3, radius: () => number, take: (index: number) => void): void;
}

/** Where a prop about to be a body of the world's again goes. */
export interface BodyRole {
  queue(index: number): void;
}

/** What takes in props the force fields have brought to rest in the air. */
export interface GatherRole {
  /**
   * Takes in a prop resting at `position`, `pulled` by the fields there, where it belongs with
   * others. `propped`: it would be moving by now if nothing stood in its way.
   */
  settle(
    step: PropStep,
    index: number,
    position: Vec3,
    rotation: ArrayLike<number>,
    pulled: Float32Array,
    propped: boolean,
  ): boolean;
}

/** Which module of a field plays which part: how modules hand props on without knowing another. */
export interface PropRoles {
  free: FreeRole;
  rest: RestRole;
  // None where the props are never bodies of the world's
  bodies?: BodyRole;
  clusters?: GatherRole;
}

/** Sends a prop off, at its velocity (PropRows), from over ground at `ground`. */
export function sendOff(roles: PropRoles, index: number, ground: number, leave: Leave): void {
  if (leave.body && roles.bodies) roles.bodies.queue(index);
  else roles.free.take(index, ground, leave.ballistic);
}
