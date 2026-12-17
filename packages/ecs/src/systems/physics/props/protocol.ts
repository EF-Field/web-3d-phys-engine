import type { Physics } from '@physics';
import type { MoveTier } from '../../../components/combat/CastEffectsComponent';
import type { KickJolt } from '../../../components/physics/WorldActionsComponent';
import type { RigidPropAir } from '../../../components/physics/RigidPropsComponent';
import {
  SIMPLE_PHYSICS,
  type SimplePhysicsConfig,
} from '../../../components/physics/SimplePhysicsComponent';
import type { Vec3 } from '../../../types/types';
import type { AirFlowGrid } from '../airFlow';
import type { PlacedZone } from '../physicsZones';
import type { AirSource } from '../propAir';
import type { PropAnomaly } from './simulation/anomalies';

/**
 * What passes between the main thread and the prop simulation (PropSimulation, run in a worker):
 * one PropInput a call, everything that happened since the last call, and one PropOutput back.
 * Props are drawn from each field's shared output buffer, which the simulation writes during a
 * call and the main thread reads once the call has returned.
 */

/** A position and a quaternion: x, y, z, then qx, qy, qz, qw. */
export type Pose = [number, number, number, number, number, number, number];

export type StaticShape =
  | { kind: 'mesh'; positions: Float32Array; indices: Uint32Array }
  | { kind: 'box'; halfExtents: Vec3 }
  | { kind: 'plane' };

/** A change to the static colliders, mirrored from the main thread's collision world. */
export type StaticChange =
  | { kind: 'add'; id: number; shape: StaticShape; pose: Pose; enabled: boolean }
  | { kind: 'pose'; id: number; pose: Pose }
  | { kind: 'enable'; id: number; enabled: boolean }
  | { kind: 'remove'; id: number };

/** A character's body as it pushes props: a capsule standing at `center`. */
export interface PusherState {
  id: number;
  center: Vec3;
  halfHeight: number;
  radius: number;
  enabled: boolean;
}

/** A prop kind as the simulation sees it: its size and weight, and the unit its look is drawn at. */
export interface FieldKind {
  // Metres
  halfExtents: Vec3;
  // Kilograms, of a prop not placed since the field was added: a placed one comes with its own
  mass: number;
  air: RigidPropAir;
  // What a prop's own scale is times when drawn (RigidPropsComponent.drawScale)
  drawUnit: number;
}

export interface FieldProp {
  kind: number;
  position: Vec3;
  rotation: [number, number, number, number];
  scale: number;
  dormant: boolean;
}

/**
 * How a field's props are while they are no bodies of the world's, and what they do together: the
 * modules the field is composed of (FieldModules), each there or not.
 */
export interface PropModuleSettings {
  // How those in free motion move. As `flight`, the default, they fly and turn as plates do, and
  // near what they can run into they are bodies of their own. As `box` each is a solid box that
  // tumbles and meets the static world, and none is ever a body: for thousands at once
  motion?: 'flight' | 'box';
  // Those that come to rest lie in heaps, over columns `cellSize` world units across, each adding
  // its thickness times `bulk` to its heap: how loose it is. Without it each lies where it stopped
  heap?: { cellSize: number; bulk: number };
  // Those force fields bring together in the air gather into balls
  clusters?: boolean;
  // Those in the air collide where they crowd; only as `flight`
  crowd?: boolean;
  // Seconds they are there, for ever without it; they go one by one over the end of it
  lifetime?: number;
}

/**
 * Props of a size each, boxes all, as they enter the world in free motion, a column for each
 * number: for thousands at once, too many for an object each (FieldProp).
 */
export interface PropTable {
  count: number;
  // World units, xyz each; quaternions, xyzw each
  positions: Float32Array;
  rotations: Float32Array;
  // Metres, xyz each
  halfExtents: Float32Array;
  // World units a second and radians a second, xyz each
  velocities: Float32Array;
  spins: Float32Array;
  // Kilograms
  masses: Float32Array;
}

export type FieldChange =
  | {
      kind: 'add';
      id: number;
      unit: number;
      kinds: FieldKind[];
      props: FieldProp[];
      // The field's props, for `props`: each of kind 0 but for its size and mass. They are in the
      // modules from the start
      table?: PropTable;
      // A sweep strike that has given its momentum up already and passes through the props: the
      // one that broke the body they are pieces of
      spentStrike?: number;
      modules?: PropModuleSettings;
      output: SharedArrayBuffer;
    }
  | { kind: 'remove'; id: number }
  | { kind: 'bulk'; id: number; bulk: number };

export type PropCommand =
  | {
      kind: 'place';
      field: number;
      index: number;
      position: Vec3;
      rotation: [number, number, number, number];
      scale: number;
      // Kilograms at its kind's size
      mass: number;
      // World units a second: what it is let go at, at rest without one
      velocity?: Vec3;
    }
  | { kind: 'retire'; field: number; index: number };

/** A throw to `to` against `gravity` alone, its arc topping `rise` over the higher end, world units. */
export interface LobInput {
  to: Vec3;
  rise: number;
  gravity: number;
}

/** A throw away from `from` along the ground at `away`, and `up` at once, world units. */
export interface AwayInput {
  from: Vec3;
  away: number;
  up: number;
}

/**
 * A kick: every prop within `region` (world units) gains `velocity` (or that of its own throw to
 * one place, LobInput, or away from one, AwayInput) at once, whatever holds it,
 * scattered about it by up to `spread` of its speed, each prop its own way. A `ballistic` kick
 * carries what it lifts clear of the air: each flies on its velocity and gravity alone until it
 * lands or a field takes it. A `jolt` (KickJolt) reaches only what rests on the ground.
 */
export interface KickInput {
  region: Physics.Volume.Shape;
  velocity: Vec3 | LobInput | AwayInput;
  spread: number;
  ballistic: boolean;
  // The ground's: only what rests in the region, turned partly away from where it set off
  jolt?: KickJolt;
}

/**
 * A force field on the props for as long as it is sent, world units: one source of the field the
 * props lie in (Physics.Field.Sum). Every prop its region reaches, a heap's bottom as much as its
 * top, is accelerated by its law and its motion dies away at its damping.
 */
export type HoldInput = Physics.Field.Source;

/**
 * A wave through the air running now (WaveComponent), world units: set off at `center`, its
 * front `front` out, its pulse `width` wide, its air there `peak` fast in a layer `depth` deep.
 */
export interface BlastInput {
  center: Vec3;
  front: number;
  width: number;
  peak: number;
  depth: number;
}

/**
 * An air blade now (AirWaveComponent), world units: a crescent reaching `radii` about `arc`
 * (points relative to `anchor`) whose air moves at `velocity`, and which came `moved` to where
 * it is over the last step: its air is all it swept.
 */
export interface AirWaveInput {
  anchor: Vec3;
  arc: number[];
  radii: number[];
  velocity: Vec3;
  moved: Vec3;
}

/**
 * A vortex a blade's swing shed, as it is now (VortexComponent): its rungs (world units,
 * relative to `anchor`) and the loops between them, each's circulation (m²/s) and core when
 * shed (m) and its age (seconds), in a world of `unit` world units a metre.
 */
export interface VortexInput {
  anchor: Vec3;
  root: number[];
  tip: number[];
  circulation: number[];
  core: number[];
  age: number[];
  unit: number;
}

/** A wind running now (WindMotorComponent), world units. */
export type WindInput = Physics.Wind.PlacedMotor;

/**
 * A blade's sweep under one of its wielder's sweeps (`strike`: the move's number): its ends a
 * frame ago (`before`: from, then to) and now, `radius` thick, over `dt` seconds, striking with
 * `mass` kg.
 */
export interface SweepInput {
  strike: number;
  // kg the blade strikes with
  mass: number;
  // How heavy a move it is, for the simple level's coefficients
  tier: MoveTier;
  before: [number, number, number, number, number, number];
  from: Vec3;
  to: Vec3;
  radius: number;
  dt: number;
}

/**
 * The scene's air flow (AirFlowComponent) as a call reads it: its grid, and a buffer the main
 * thread writes the flow into just before each call (`flowViews`). The buffer is kept while the
 * grid keeps its size.
 */
export interface FlowInput extends AirFlowGrid {
  buffer: SharedArrayBuffer;
  wind: Vec3;
  ambientDensity: number;
}

/** The flow buffer's parts: the face velocities, then the cells' densities. */
export interface FlowViews {
  u: Float32Array;
  v: Float32Array;
  w: Float32Array;
  density: Float32Array;
}

function flowSizes({ nx, ny, nz }: AirFlowGrid): [number, number, number, number] {
  return [(nx + 1) * ny * nz, nx * (ny + 1) * nz, nx * ny * (nz + 1), nx * ny * nz];
}

export function flowBytes(grid: AirFlowGrid): number {
  return 4 * flowSizes(grid).reduce((a, b) => a + b, 0);
}

export function flowViews(buffer: SharedArrayBuffer, grid: AirFlowGrid): FlowViews {
  const [u, v, w, density] = flowSizes(grid);
  return {
    u: new Float32Array(buffer, 0, u),
    v: new Float32Array(buffer, 4 * u, v),
    w: new Float32Array(buffer, 4 * (u + v), w),
    density: new Float32Array(buffer, 4 * (u + v + w), density),
  };
}

// The longest step, and the most steps one call runs: a longer call is cut into steps no longer
// than STEP, and time beyond MAX_STEPS of them is not simulated
export const STEP = 1 / 60;
export const MAX_STEPS = 4;

/** The rates, in ticks a simulated second, the props can be stepped at (PropWorldSystem.rate). */
export const PROP_RATES = [30, 60] as const;
export type PropRate = (typeof PROP_RATES)[number];

export interface PropInput {
  // Simulated seconds the call steps through: whole ticks of the props' rate
  dt: number;
  statics: StaticChange[];
  // Every character body there is now; one not listed is gone
  pushers: PusherState[];
  fields: FieldChange[];
  commands: PropCommand[];
  // The bodies moving now, each part a ball at its velocity
  wakes: AirSource[];
  // The scene's simulated air, when it has one
  flow: FlowInput | undefined;
  // The places worked out at a level of their own (PhysicsZoneComponent)
  zones: PlacedZone[];
  // The simple level's coefficients
  simple: SimplePhysicsConfig;
  // The blast waves running now
  blasts: BlastInput[];
  kicks: KickInput[];
  sweeps: SweepInput[];
  // What the casts hold on the props now
  holds: HoldInput[];
  // The air waves flying now
  airWaves: AirWaveInput[];
  winds: WindInput[];
  // The vortices turning now
  vortices: VortexInput[];
  // The moves going on: what a sweep has hit is forgotten once its move ends
  strikes: number[];
  // The planes about what the camera sees (viewPlanes); without a camera everything counts as seen
  view: Float32Array | undefined;
  // Whether the call runs its self-checks (PropWatch), which cost a pass over every prop
  checks: boolean;
}

/** Where a field's props are, for the inspector. */
export interface FieldStats {
  piled: number;
  flying: number;
  clustered: number;
  clusters: number;
  moving: number;
  sleeping: number;
  // Lifted out of the heaps to come back as bodies, not yet handed out
  queued: number;
  // Of the flying: how many a blow still carries, how many lie packed among others, how many
  // are slow enough to come to rest, and their mean speed, m/s
  carried: number;
  packed: number;
  slow: number;
  speed: number;
}

/** Milliseconds a call spent in each part of the simulation. */
export interface PropPhases {
  modules: number;
  bodies: number;
  world: number;
  // The modules' part by stage (PropStages.spent)
  stages: Record<string, number>;
}

export interface PropOutput {
  // Simulated seconds this call stepped through: `dt`, up to the most steps a call runs
  stepped: number;
  // Milliseconds the call took
  callMs: number;
  phases: PropPhases;
  stats: { id: number; stats: FieldStats }[];
  // What the call's self-checks found (PropWatch)
  anomalies: PropAnomaly[];
}

/** Where a prop is (its state byte in the output). */
export const PropState = {
  DORMANT: 0,
  MOVING: 1,
  ASLEEP: 2,
  PILED: 3,
  FLYING: 4,
  CLUSTERED: 5,
} as const;

/**
 * The floats a prop's pose takes in the output: its position, its rotation (a quaternion x, y,
 * z, w) and the scale it is drawn at, 0 for one that draws nothing.
 */
export const POSE_FLOATS = 8;

/**
 * A field's output buffer: `count` props' poses, the props whose poses the last call wrote, those
 * whose states it changed, and a state byte each.
 */
export function outputBytes(count: number): number {
  // Poses and the lists first: the byte states after them start aligned
  return count * POSE_FLOATS * 4 + 2 * (count + 1) * 4 + Math.ceil(count / 4) * 4;
}

export interface FieldOutput {
  // Every prop's pose as last written: a call writes only those of the props that moved
  poses: Float32Array;
  // How many props' poses the last call wrote, then which
  written: Int32Array;
  // How many props' states the last call changed, then which
  restated: Int32Array;
  states: Uint8Array;
}

export function fieldOutput(buffer: SharedArrayBuffer, count: number): FieldOutput {
  const poses = count * POSE_FLOATS * 4;
  return {
    poses: new Float32Array(buffer, 0, count * POSE_FLOATS),
    written: new Int32Array(buffer, poses, count + 1),
    restated: new Int32Array(buffer, poses + (count + 1) * 4, count + 1),
    states: new Uint8Array(buffer, poses + 2 * (count + 1) * 4, count),
  };
}

export function emptyInput(): PropInput {
  return {
    dt: 0,
    statics: [],
    pushers: [],
    fields: [],
    commands: [],
    wakes: [],
    flow: undefined,
    zones: [],
    simple: SIMPLE_PHYSICS,
    blasts: [],
    kicks: [],
    sweeps: [],
    holds: [],
    airWaves: [],
    winds: [],
    vortices: [],
    strikes: [],
    view: undefined,
    checks: false,
  };
}
