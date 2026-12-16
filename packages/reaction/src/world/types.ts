import type { Air } from '../air/air';
import type { AirDraw, AirDrawn } from '../air/draws';
import type { AirTie } from '../air/ties';
import type { CellForces } from '../air/forces';
import type { Push } from '../air/momentum';
import type { Body } from '../core/body';
import type { Contact } from '../core/contact';
import type { Flame, FlameExposure } from '../core/flame';
import type { GasVolume } from '../core/gas';
import type { Box, Extent, Vec3 } from '../core/geometry';
import type { Medium } from '../core/medium';
import type { Rules } from '../core/rules';
import type { Burn, Burning, Source } from '../core/step';
import type { SurfaceField } from '../gpu/SurfaceField';
import type { SurfaceOrigin } from '../surface/coupling';
import type { Surface } from '../surface/surface';

/**
 * A carrier of the reaction world as the step works on it: a body, the layers under it, where
 * it rests and what acts on it. Whoever holds one (an entity's component, a worker's table)
 * keeps it; the step imports no scene graph.
 */
export interface Carrier {
  layers: Body[];
  layerExchange: number;
  sources: Source[];
  laid: Source[];
  base: Vec3;
  room: Vec3 | undefined;
  gap: number | undefined;
  // One of a great many small ones: what it and the others radiate at each other goes through
  // the cells of a grid (core/crowd.ts) and not from body to body
  readonly crowded?: boolean;
  drain: Carrier | undefined;
  burning: Burning | undefined;
  awaiting: { burns: Burn[]; outside: number; fed: number; span: number }[];
  readonly body: Body;
  readonly acting: readonly Source[];
  readonly extent: Extent;
  readonly mass: number;
}

/**
 * The scene's air where something else steps it (the GPU, gpu/AirField.ts): what the reaction
 * step asks of it and is told by it, the carriers named by keys of the asker's choosing. The
 * answers come frames after the asking.
 */
export interface AirStepper {
  // s the air is owed
  owed: number;
  /** The cells in the box are read: what the air's copy here holds of them is kept current. */
  watch(box: Box): void;
  setTies(ties: ReadonlyMap<unknown, AirTie>): void;
  addDraws(draws: ReadonlyMap<unknown, AirDraw>): void;
  addPushes(pushes: Iterable<Push>): void;
  setForces(forces: CellForces | undefined): void;
  takeDrawn(): Map<unknown, AirDrawn>;
  takeExchanged(): Map<unknown, number>;
  release(): void;
}

/** Two carriers touching. */
export interface CarrierContact extends Contact {
  a: Carrier;
  b: Carrier;
  heat: number;
  liquid: number;
}

/** A carrier standing in or near a fire: the flames of `sources` as one (core/fire.ts). */
export interface CarrierExposure extends FlameExposure {
  flame: Flame;
  sources: Carrier[];
  target: Carrier;
  heat: number;
}

/** Two carriers that see each other. */
export interface CarrierSight {
  a: Carrier;
  b: Carrier;
  area: number;
  heat: number;
}

/** The scene the carriers react in, as the step reads and writes it. */
export interface ReactionScene {
  rules: Rules;
  medium: Medium;
  timeScale: number;
  paused: boolean;
  windDirection: Vec3;
  contacts: CarrierContact[];
  exposures: CarrierExposure[];
  sights: CarrierSight[];
  gas: GasVolume | undefined;
  air: Air | undefined;
  pushes: Push[];
  forces: CellForces | undefined;
  airField?: AirStepper;
  enclosure: { temperature: number; conductance: number };
  basin: Carrier | undefined;
  simulatedAir(): AirStepper | undefined;
}

/** The ground under the carriers, as the step reads and writes it. */
export interface Ground {
  surface: Surface;
  origin: SurfaceOrigin;
  heat: number;
  soaked: number;
  shed: number;
  vapor: number;
  medium?: Medium;
  field?: SurfaceField;
  simulated(rules: Rules): SurfaceField | undefined;
}
