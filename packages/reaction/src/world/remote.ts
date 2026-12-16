import { addChange, type Air } from '../air/air';
import type { AirDraw, AirDrawn } from '../air/draws';
import type { AirTie } from '../air/ties';
import { movedCell } from '../air/tiles';
import type { Box } from '../core/geometry';
import type { Rules } from '../core/rules';
import { type PropStore, propStride, PROP_ROW, type PropMatter } from './props';
import {
  type AirGrid,
  type FieldInput,
  type FieldOutput,
  PROP_CALL,
  PROP_CALL_FLOATS,
  type ReactionInput,
  type ReactionOutput,
} from './protocol';
import type { Reactions } from './reactions';
import type { AirStepper, Carrier, Ground, ReactionScene } from './types';

/**
 * The thread the reactions are stepped on, as taken for one scene: `transfer` names the
 * buffers of the input that go over with it.
 */
export interface ReactionLink {
  run(input: ReactionInput, transfer: Transferable[]): Promise<ReactionOutput>;
  release(): void;
}

// The props of a field stepped elsewhere: the calls are kept for the next input, the rows are
// those of the last output. However long that input waits, it holds one place and one heat of a
// prop since it last came: a later place stands for the earlier, a later heat adds its time
class RemoteProps implements PropStore {
  ambient = 293.15;
  applied = 0;
  reported = 0;
  rows = new Float64Array(0);
  count = 0;
  readonly stride: number;
  readonly burnt: number[] = [];
  private calls = new Float64Array(PROP_CALL_FLOATS * 256);
  private pending = 0;
  // By prop, where in `calls` its place and its heat are
  private readonly placeAt = new Map<number, number>();
  private readonly heatAt = new Map<number, number>();
  private described = false;
  private spareCalls: Float64Array | undefined;
  private spareRows: Float64Array | undefined;
  private readonly rowAt = new Map<number, number>();

  constructor(
    readonly rules: Rules,
    private readonly matter: readonly (PropMatter | undefined)[],
    private readonly awaited: () => boolean,
  ) {
    this.stride = propStride(rules);
  }

  get listening(): boolean {
    return !this.awaited();
  }

  enter(index: number, kind: number, scale: number): void {
    this.forget(index);
    this.call(PROP_CALL.enter, index, kind, scale);
  }

  park(index: number): void {
    this.forget(index);
    this.call(PROP_CALL.park, index);
  }

  discard(index: number): void {
    this.forget(index);
    this.call(PROP_CALL.discard, index);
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
    const at = this.placeAt.get(index) ?? this.reserve(this.placeAt, index);
    this.write(at, PROP_CALL.place, index, x, y, z, wide, high, deep);
  }

  heat(index: number, temperature: number, conductance: number, seconds: number): void {
    const known = this.heatAt.get(index);
    const given = known === undefined ? 0 : this.calls[known + 4];
    const at = known ?? this.reserve(this.heatAt, index);
    this.write(at, PROP_CALL.heat, index, temperature, conductance, given + seconds);
  }

  clear(): void {
    this.placeAt.clear();
    this.heatAt.clear();
    this.call(PROP_CALL.clear);
    this.count = 0;
    this.rowAt.clear();
  }

  rowOf(index: number): number {
    return this.rowAt.get(index) ?? -1;
  }

  /** The calls since the last input, as the field's part of the next; `transfer` gets its buffers. */
  take(id: string, transfer: Transferable[]): FieldInput {
    const input: FieldInput = {
      id,
      matter: this.described ? undefined : this.matter,
      ambient: this.ambient,
      calls: this.calls,
      count: this.pending,
      applied: this.applied,
      rows: this.spareRows,
    };
    transfer.push(this.calls.buffer);
    if (this.spareRows) transfer.push(this.spareRows.buffer);
    const { length } = this.calls;
    this.described = true;
    this.calls = this.spareCalls ?? new Float64Array(length);
    this.spareCalls = undefined;
    this.spareRows = undefined;
    this.pending = 0;
    this.placeAt.clear();
    this.heatAt.clear();
    return input;
  }

  receive(output: FieldOutput): void {
    if (this.rows.length > 0) this.spareRows = this.rows;
    this.rows = output.rows;
    this.count = output.count;
    this.reported = output.reported;
    for (const index of output.burnt) this.burnt.push(index);
    if (output.calls.length >= this.calls.length) this.spareCalls = output.calls;
    this.rowAt.clear();
    for (let at = 0; at < this.count * this.stride; at += this.stride) {
      this.rowAt.set(this.rows[at + PROP_ROW.index], at);
    }
  }

  // What was said of a prop before it came or went no longer stands for what is said after
  private forget(index: number): void {
    this.placeAt.delete(index);
    this.heatAt.delete(index);
  }

  private reserve(kept: Map<number, number>, index: number): number {
    const at = this.pending++ * PROP_CALL_FLOATS;
    kept.set(index, at);
    return at;
  }

  private call(op: number, a = 0, b = 0, c = 0): void {
    this.write(this.pending++ * PROP_CALL_FLOATS, op, a, b, c);
  }

  private write(at: number, op: number, a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0): void {
    this.applied++;
    let { calls } = this;
    if (at + PROP_CALL_FLOATS > calls.length) {
      calls = new Float64Array(calls.length * 2);
      calls.set(this.calls);
      this.calls = calls;
    }
    calls[at] = op;
    calls[at + 1] = a;
    calls[at + 2] = b;
    calls[at + 3] = c;
    calls[at + 4] = d;
    calls[at + 5] = e;
    calls[at + 6] = f;
    calls[at + 7] = g;
  }
}

// s: the most of the scene's time the reactions may be behind, and the most of it one input
// carries: what a step gives the air it gives at once, and seconds of a fire at once blow its
// cells empty
const MAX_OWED = 0.25;
const MAX_SPAN = 0.05;

/**
 * The reactions stepped on another thread (world/world.ts over a ReactionLink): the loose
 * props that react in the scene's air, the air stepped here by an AirStepper and its cells in shared
 * memory (createAirGrid's `shared`). Every update the air is given its time, and one input at
 * a time goes over: the calls on the props and the air's answers since the last. What comes
 * back is laid on the air as it is then: the props' rows are a frame or more behind, and so is
 * what they gave the air and asked of it. While the other thread is busy the time to step adds
 * up, so the reactions fall behind the frames in steps, never the frames behind them.
 *
 * Carriers that are no loose props, a ground and a closed gas are not stepped there: a scene with
 * any is refused.
 */
export class RemoteReactions implements Reactions {
  private readonly fields = new Map<string, RemoteProps>();
  private link: ReactionLink | undefined;
  private opening = false;
  private disposed = false;
  private running = false;
  private failed: unknown;
  // s of the scene's time no input has carried yet
  private owed = 0;
  private rules: Rules | undefined;
  private air: Air | undefined;
  // The boxes whose cells the last output read, watched until the next
  private watched = new Float64Array(0);
  private watches = 0;
  // Answers to askings the air could not be given: their cells had left its grid
  private unplaced = new Map<number, AirDrawn>();

  constructor(private readonly open: () => Promise<ReactionLink>) {}

  props(field: string, rules: Rules, matter: readonly (PropMatter | undefined)[]): PropStore {
    let props = this.fields.get(field);
    if (props?.rules !== rules) {
      props = new RemoteProps(rules, matter, () => this.running || !this.link);
      this.fields.set(field, props);
    }
    return props;
  }

  update(
    scene: ReactionScene,
    carriers: readonly Carrier[],
    ground: Ground | undefined,
    deltaTime: number,
  ): void {
    if (this.failed) throw this.failed;
    if (carriers.length > 0 || ground || scene.gas) {
      throw new Error(
        'reactions on another thread: only loose props in open air are stepped there',
      );
    }
    const { air } = scene;
    const stepper = scene.simulatedAir();
    if (!air || !stepper) {
      throw new Error('reactions on another thread: the scene needs an air that is stepped here');
    }
    if (scene.paused) return;
    const span = deltaTime * scene.timeScale;
    stepper.owed += span;
    stepper.setForces(scene.forces);
    if (scene.pushes.length > 0) {
      stepper.addPushes(scene.pushes);
      scene.pushes = [];
    }
    const box: Box = { center: [0, 0, 0], size: [0, 0, 0] };
    for (let at = 0; at < this.watches * 6; at += 6) {
      for (let k = 0; k < 3; k++) {
        box.center[k] = (this.watched[at + k] + this.watched[at + 3 + k]) / 2;
        box.size[k] = this.watched[at + 3 + k] - this.watched[at + k];
      }
      stepper.watch(box);
    }
    // Reactions that cannot keep up with the scene run slow: the time they are behind by is
    // bounded
    this.owed = Math.min(this.owed + span, MAX_OWED);
    if (this.running) return;
    if (!this.link) {
      if (this.opening) return;
      this.opening = true;
      this.open().then(
        (link) => {
          if (this.disposed) link.release();
          else this.link = link;
        },
        (error) => (this.failed = error),
      );
      return;
    }
    this.send(this.link, scene, air, stepper);
  }

  dispose(): void {
    this.disposed = true;
    this.link?.release();
    this.link = undefined;
    this.fields.clear();
  }

  private send(link: ReactionLink, scene: ReactionScene, air: Air, stepper: AirStepper): void {
    const fresh = this.rules !== scene.rules;
    if (fresh) {
      this.rules = scene.rules;
      this.air = undefined;
    }
    const transfer: Transferable[] = [];
    const sent: [RemoteProps, string][] = [];
    const fields: FieldInput[] = [];
    for (const [id, props] of this.fields) {
      if (props.rules !== scene.rules) continue;
      fields.push(props.take(id, transfer));
      sent.push([props, id]);
    }
    const drawn = this.unplaced;
    this.unplaced = new Map();
    for (const [uid, answer] of stepper.takeDrawn()) addDrawn(drawn, uid as number, answer);
    const span = Math.min(this.owed, MAX_SPAN);
    const input: ReactionInput = {
      content: fresh ? scene.rules.content : undefined,
      span,
      medium: scene.medium,
      windDirection: scene.windDirection,
      air: {
        grid: this.air === air ? undefined : gridOf(air),
        origin: [air.origin[0], air.origin[1], air.origin[2]],
        wind: [air.wind[0], air.wind[1], air.wind[2]],
        reservoir: air.reservoir,
      },
      fields,
      drawn: [...drawn],
      exchanged: [...stepper.takeExchanged()] as [number, number][],
    };
    this.air = air;
    this.owed -= span;
    this.running = true;
    link.run(input, transfer).then(
      (output) => {
        this.running = false;
        if (this.disposed) return;
        output.fields.forEach((field, k) => {
          const [props, id] = sent[k];
          // A store made anew meanwhile holds nothing these rows speak of
          if (this.fields.get(id) === props) props.receive(field);
        });
        if (scene.air === air && scene.simulatedAir() === stepper) {
          this.layOnAir(air, stepper, output.air);
        }
      },
      (error) => (this.failed = error),
    );
  }

  // What the props gave the air and asked of it, laid on the air as it lies now: the grid may
  // have moved since the cells were counted
  private layOnAir(air: Air, stepper: AirStepper, from: ReactionOutput['air']): void {
    const dx = Math.round((air.origin[0] - from.origin[0]) / air.cellSize);
    const dz = Math.round((air.origin[2] - from.origin[2]) / air.cellSize);
    const { tiling } = air.changes;
    const now = (cell: number): number =>
      dx === 0 && dz === 0 ? cell : movedCell(tiling, cell, dx, dz);
    for (let at = 0; at < from.changes * 3; at += 3) {
      const cell = now(from.changed[at]);
      // What was given to a cell the window has left is the atmosphere's
      if (cell >= 0) addChange(air, cell, from.changed[at + 1], from.changed[at + 2]);
    }
    const { ledger } = air;
    ledger.heat += from.heat;
    ledger.depositedEnthalpy += from.depositedEnthalpy;
    for (let s = 0; s < from.deposited.length; s++) {
      ledger.deposited[s] += from.deposited[s];
      ledger.unmet[s] += from.unmet[s];
    }
    for (const step of from.draws) {
      const draws = new Map<number, AirDraw>();
      for (const [uid, draw] of step) {
        const placed = dx === 0 && dz === 0 ? draw : movedDraw(draw, now);
        if (placed) draws.set(uid, placed);
        else addDrawn(this.unplaced, uid, unserved(draw));
      }
      if (draws.size > 0) stepper.addDraws(draws);
    }
    const ties = new Map<number, AirTie>();
    for (const [uid, tie] of from.ties) {
      const placed = dx === 0 && dz === 0 ? tie : movedTie(tie, now);
      if (placed) ties.set(uid, placed);
    }
    stepper.setTies(ties);
    this.watched = from.watched;
    this.watches = from.watches;
  }
}

function gridOf(air: Air): AirGrid {
  if (!(air.masses.buffer instanceof SharedArrayBuffer)) {
    throw new Error("reactions on another thread: the air's cells must lie in shared memory");
  }
  return {
    size: [air.nx, air.ny, air.nz],
    cellSize: air.cellSize,
    open: air.open,
    masses: air.masses,
    enthalpy: air.enthalpy,
    u: air.u,
    v: air.v,
    w: air.w,
  };
}

// The positions in `cells` of those still in the grid, and where they lie now
function kept(cells: readonly number[], now: (cell: number) => number): [number[], number[]] {
  const at: number[] = [];
  const moved: number[] = [];
  cells.forEach((cell, k) => {
    const cell2 = now(cell);
    if (cell2 < 0) return;
    at.push(k);
    moved.push(cell2);
  });
  return [at, moved];
}

// A draw on the cells as they lie now; undefined when none of its cells is in the grid any more
function movedDraw(draw: AirDraw, now: (cell: number) => number): AirDraw | undefined {
  const [at, cells] = kept(draw.cells, now);
  if (cells.length === 0) return undefined;
  const pick = (values: readonly number[]): number[] => at.map((k) => values[k]);
  const masses = new Map<number, number[]>();
  for (const [substance, values] of draw.masses) masses.set(substance, pick(values));
  if (!draw.use) return { cells, masses };
  const gases = new Map<number, { mass: number[]; enthalpy: number[] }>();
  for (const [substance, made] of draw.use.gases) {
    gases.set(substance, { mass: pick(made.mass), enthalpy: pick(made.enthalpy) });
  }
  return {
    cells,
    masses,
    use: { substance: draw.use.substance, heat: pick(draw.use.heat), gases },
  };
}

function movedTie(tie: AirTie, now: (cell: number) => number): AirTie | undefined {
  const [at, cells] = kept(tie.cells, now);
  if (cells.length === 0) return undefined;
  return {
    cells,
    conductances: at.map((k) => tie.conductances[k]),
    temperature: tie.temperature,
  };
}

// The answer to a draw no cell served: nothing got of all it asked
function unserved(draw: AirDraw): AirDrawn {
  const asked = new Map<number, number>();
  for (const [substance, values] of draw.masses) {
    let sum = 0;
    for (const value of values) sum += value;
    asked.set(substance, sum);
  }
  return { masses: new Map(), asked, enthalpy: 0, draws: 1 };
}

// One answer per carrier: a further one for the same is added to it
function addDrawn(answers: Map<number, AirDrawn>, uid: number, more: AirDrawn): void {
  const known = answers.get(uid);
  if (!known) {
    answers.set(uid, more);
    return;
  }
  for (const [substance, mass] of more.masses) {
    known.masses.set(substance, (known.masses.get(substance) ?? 0) + mass);
  }
  for (const [substance, mass] of more.asked) {
    known.asked.set(substance, (known.asked.get(substance) ?? 0) + mass);
  }
  known.enthalpy += more.enthalpy;
  known.draws += more.draws;
}
