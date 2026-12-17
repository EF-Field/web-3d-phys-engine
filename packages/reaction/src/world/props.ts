import { type Body, createBody, equilibrate, measure } from '../core/body';
import { flameBase } from '../core/flame';
import type { Extent, Vec3 } from '../core/geometry';
import { giveMatter, type Matter, takeMatterInto, wholeExtent, wholeMass } from '../core/layers';
import type { Rules } from '../core/rules';
import type { Burn, Burning, Source } from '../core/step';
import type { Carrier } from './types';

/** What a loose prop of a kind is made of, at its kind's size. */
export interface PropMatter {
  // kg of each substance
  parts: { substance: string; mass: number }[];
  // m² of surface, every face
  area: number;
  // m its surface stays from what it lies against; the rules' joint gap when unset
  gap?: number;
}

// A kind's matter before anything burnt, at the kind's size
interface Fresh {
  matter: Matter;
  // kg, m³
  mass: number;
  volume: number;
}

/**
 * A prop as its row says it was when the props last reported: the floats of one row, then the
 * kg of every phase of every substance its outside holds (Body.phaseMass).
 */
export const PROP_ROW = {
  // Its index in the field
  index: 0,
  // K, and kg of the whole of it
  temperature: 1,
  mass: 2,
  // Share of it alight
  lit: 3,
  // Its flame: W released, W radiated, m wide, K, and the m² it stands on
  power: 4,
  radiated: 5,
  diameter: 6,
  flameTemperature: 7,
  flameBase: 8,
  // m: where it lies
  x: 9,
  y: 10,
  z: 11,
  phases: 12,
} as const;

/** Floats of a prop's row under `rules`. */
export function propStride(rules: Rules): number {
  return PROP_ROW.phases + createBody(rules, { parts: [], temperature: 0 }).phaseMass.length;
}

/**
 * The reacting props of a field of loose props as who holds the props sees them: calls that say
 * what happens to the props and return nothing, and the rows of the last report. The props may
 * be stepped on another thread (world/remote.ts): a row then is some frames old.
 */
export interface PropStore {
  readonly rules: Rules;
  /** K a prop's matter is at when it first reacts: the air's. */
  ambient: number;
  /**
   * Whether the next step is about to take the calls. Until then it only wants to know who comes
   * and goes and the heat laid: where a prop lies now is not where it will lie when the step is
   * taken.
   */
  readonly listening: boolean;
  /** Calls taken so far, and how many of them the rows of the last report have seen. */
  readonly applied: number;
  readonly reported: number;
  /** The rows of the last report, `count` of `stride` floats (PROP_ROW). */
  readonly rows: Float64Array;
  readonly count: number;
  readonly stride: number;
  /** The props that burnt away, for their holder to take out of the world. */
  readonly burnt: number[];
  /**
   * Prop `index`, of `kind` and `scale` times its kind's matter, reacts from now on, with what
   * it holds: what it had when it was parked, or its kind's matter.
   */
  enter(index: number, kind: number, scale: number): void;
  /** A prop reacts no more; what it holds is kept for when it enters again. */
  park(index: number): void;
  /** A prop is out of the world, with what it holds: reacting or parked. */
  discard(index: number): void;
  /** Where a prop lies: the middle of its underside and the upright box it takes, m. */
  place(
    index: number,
    x: number,
    y: number,
    z: number,
    wide: number,
    high: number,
    deep: number,
  ): void;
  /**
   * `seconds` more of the heat laid where a prop lies: a bath of `temperature` K through
   * `conductance`. It is given over the steps to come, however late they are: what a burst
   * gives does not depend on how the steps keep up.
   */
  heat(index: number, temperature: number, conductance: number, seconds: number): void;
  /** No prop reacts, and what they held is gone; what the parked props hold stays. */
  clear(): void;
  /** Where the row of prop `index` starts in `rows`, or -1 when the last report had none. */
  rowOf(index: number): number;
}

type Bath = Extract<Source, { kind: 'bath' }>;

// s: the most heat a prop is still to be given. Steps that never catch up must not leave one
// heated long after the heat is gone; a move's burst lasts less
const MAX_HEAT_DUE = 1;

// One prop of a field, reacting
class PropBody implements Carrier {
  index = 0;
  // Its own among every reacting prop there ever was, a record used again included
  uid = 0;
  slot = 0;
  layers: Body[] = [];
  layerExchange = 0;
  sources: Source[] = [];
  laid: Source[] = [];
  base: Vec3 = [0, 0, 0];
  room: Vec3 | undefined = [0, 0, 0];
  gap: number | undefined = undefined;
  readonly crowded = true;
  drain: Carrier | undefined = undefined;
  burning: Burning | undefined = undefined;
  awaiting: { burns: Burn[]; outside: number; fed: number; span: number }[] = [];
  // What heats it, W/m²K of it, and the s of it no step has given yet
  readonly bath: Bath = { kind: 'bath', temperature: 0, conductance: 0 };
  conductance = 0;
  due = 0;
  readonly heated: Source[] = [this.bath];
  readonly unheated: Source[] = [];

  get body(): Body {
    return this.layers[0];
  }

  get acting(): readonly Source[] {
    return this.laid;
  }

  get extent(): Extent {
    return wholeExtent(this.layers);
  }

  get mass(): number {
    return wholeMass(this.layers);
  }
}

/**
 * The loose props of one field as carriers, each prop that reacts one of its own: a body of the
 * prop's matter in the upright box the prop takes where it lies. A prop that stops reacting
 * keeps what it holds here, parked, for when it reacts again.
 *
 * Who holds the props says what happens to them and reads only what `report` wrote: the calls
 * return nothing, so the props may be stepped elsewhere and their rows read late.
 */
export class PropBodies implements PropStore {
  /** The reacting props, as the step takes them. */
  readonly carriers: PropBody[] = [];
  ambient = 293.15;
  // They are stepped where they are told
  readonly listening = true;
  applied = 0;
  reported = 0;
  rows = new Float64Array(0);
  count = 0;
  readonly stride: number;
  readonly burnt: number[] = [];
  private made = 0;

  private readonly bodies = new Map<number, PropBody>();
  private readonly parked = new Map<number, Matter>();
  private readonly rowAt = new Map<number, number>();
  private readonly fresh: (Fresh | undefined)[] = [];
  private readonly spareBodies: PropBody[] = [];
  private readonly spareMatter: Matter[] = [];

  constructor(
    readonly rules: Rules,
    // By the field's kinds; a kind without takes no part in the reactions
    private readonly matter: readonly (PropMatter | undefined)[],
    // Which of the stores stepped together this is: their props' uids differ by it
    private readonly series = 0,
  ) {
    this.stride = propStride(rules);
  }

  enter(index: number, kind: number, scale: number): void {
    this.applied++;
    if (this.bodies.has(index)) return;
    const fresh = this.freshOf(kind);
    const matter = this.matter[kind]!;
    const prop = this.spareBodies.pop() ?? new PropBody();
    prop.index = index;
    prop.uid = this.series * 2 ** 32 + ++this.made;
    prop.layers = [createBody(this.rules, { parts: [], temperature: this.ambient })];
    prop.layerExchange = 0;
    prop.laid = prop.unheated;
    prop.due = 0;
    prop.gap = matter.gap;
    prop.burning = undefined;
    prop.awaiting = [];
    prop.slot = this.carriers.length;
    this.carriers.push(prop);
    this.bodies.set(index, prop);
    const { body } = prop;
    const parked = this.parked.get(index);
    if (parked) {
      giveMatter(body, parked, 1);
      this.parked.delete(index);
      this.spareMatter.push(parked);
    } else {
      giveMatter(body, fresh.matter, scale);
    }
    // Its surface is the kind's at its size, shrinking as it burns
    body.shape = (matter.area * scale) / Math.cbrt(fresh.volume * scale) ** 2;
    equilibrate(this.rules, body);
    measure(this.rules, body);
  }

  park(index: number): void {
    this.applied++;
    const prop = this.bodies.get(index);
    if (!prop) return;
    const matter = this.spareMatter.pop() ?? {
      masses: new Float64Array(this.rules.substances.length),
      enthalpy: 0,
    };
    matter.masses.fill(0);
    matter.enthalpy = 0;
    for (const layer of prop.layers) takeMatterInto(layer, 1, matter);
    this.parked.set(index, matter);
    this.remove(prop);
  }

  discard(index: number): void {
    this.applied++;
    const prop = this.bodies.get(index);
    if (prop) this.remove(prop);
    const parked = this.parked.get(index);
    if (!parked) return;
    this.parked.delete(index);
    this.spareMatter.push(parked);
  }

  place(
    index: number,
    x: number,
    y: number,
    z: number,
    wide: number,
    high: number,
    deep: number,
  ): void {
    this.applied++;
    const prop = this.bodies.get(index);
    if (!prop) return;
    prop.base[0] = x;
    prop.base[1] = y;
    prop.base[2] = z;
    const room = prop.room!;
    room[0] = wide;
    room[1] = high;
    room[2] = deep;
  }

  /**
   * Makes the props ready for a step of `span` s: each shows the world the outside of its box,
   * and is given the heat due to it, as much weaker as it falls short of the step.
   */
  prepare(span: number): void {
    for (const prop of this.carriers) {
      const { body } = prop;
      const [wide, high, deep] = prop.room!;
      // A box drawn about a prop that lies aslant has more outside than the prop has surface
      body.outside = Math.min(2 * (wide * high + high * deep + deep * wide), body.area);
      const given = Math.min(prop.due, span);
      prop.laid = given > 0 ? prop.heated : prop.unheated;
      if (given > 0) prop.bath.conductance = prop.conductance * (given / span);
      prop.due -= given;
    }
  }

  heat(index: number, temperature: number, conductance: number, seconds: number): void {
    this.applied++;
    const prop = this.bodies.get(index);
    if (!prop) return;
    prop.bath.temperature = temperature;
    prop.conductance = conductance;
    prop.due = Math.min(prop.due + seconds, MAX_HEAT_DUE);
  }

  clear(): void {
    this.applied++;
    for (const prop of this.carriers) {
      prop.layers = [];
      this.spareBodies.push(prop);
    }
    this.carriers.length = 0;
    this.bodies.clear();
    this.count = 0;
    this.rowAt.clear();
  }

  /**
   * Writes every reacting prop's row, after `prepare` and a step. A prop that burnt away, the
   * air owing it no answer, goes here: it is listed in `burnt` and reacts no more.
   */
  report(): void {
    this.reported = this.applied;
    const { stride } = this;
    if (this.rows.length < this.carriers.length * stride) {
      this.rows = new Float64Array(Math.max(16, this.carriers.length * 2) * stride);
    }
    this.rowAt.clear();
    this.count = 0;
    for (let slot = this.carriers.length - 1; slot >= 0; slot--) {
      const prop = this.carriers[slot];
      const mass = prop.mass;
      if (!(mass > 0) && prop.awaiting.length === 0) {
        this.burnt.push(prop.index);
        this.remove(prop);
        continue;
      }
      const { body } = prop;
      const { flame } = body;
      const at = this.count * stride;
      const { rows } = this;
      rows[at + PROP_ROW.index] = prop.index;
      rows[at + PROP_ROW.temperature] = body.temperature;
      rows[at + PROP_ROW.mass] = mass;
      rows[at + PROP_ROW.lit] = body.lit;
      rows[at + PROP_ROW.power] = flame.power;
      rows[at + PROP_ROW.radiated] = flame.radiated;
      rows[at + PROP_ROW.diameter] = flame.diameter;
      rows[at + PROP_ROW.flameTemperature] = flame.temperature;
      rows[at + PROP_ROW.flameBase] = flameBase(body);
      rows[at + PROP_ROW.x] = prop.base[0];
      rows[at + PROP_ROW.y] = prop.base[1];
      rows[at + PROP_ROW.z] = prop.base[2];
      rows.set(body.phaseMass, at + PROP_ROW.phases);
      this.rowAt.set(prop.index, at);
      this.count++;
    }
  }

  rowOf(index: number): number {
    return this.rowAt.get(index) ?? -1;
  }

  private remove(prop: PropBody): void {
    const last = this.carriers.pop()!;
    if (last !== prop) {
      this.carriers[prop.slot] = last;
      last.slot = prop.slot;
    }
    this.bodies.delete(prop.index);
    prop.layers = [];
    this.spareBodies.push(prop);
  }

  // A kind's matter before anything burnt, in the air the first of it met
  private freshOf(kind: number): Fresh {
    const known = this.fresh[kind];
    if (known) return known;
    const matter = this.matter[kind]!;
    const body = createBody(this.rules, {
      parts: matter.parts,
      temperature: this.ambient,
      area: matter.area,
    });
    const fresh: Fresh = {
      matter: { masses: body.masses, enthalpy: body.enthalpy },
      mass: body.mass,
      volume: body.volume,
    };
    this.fresh[kind] = fresh;
    return fresh;
  }
}
