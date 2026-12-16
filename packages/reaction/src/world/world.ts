import { type Air, createAirGrid } from '../air/air';
import type { AirDraw, AirDrawn } from '../air/draws';
import type { CellForces } from '../air/forces';
import type { Push } from '../air/momentum';
import type { AirTie } from '../air/ties';
import type { Box } from '../core/geometry';
import { compileRules, type Rules } from '../core/rules';
import { PropBodies } from './props';
import {
  type AirGrid,
  type FieldOutput,
  type ReactionInput,
  type ReactionOutput,
  replayPropCalls,
} from './protocol';
import { ReactionStep } from './step';
import type { AirStepper, Carrier, ReactionScene } from './types';

type Identified = Carrier & { uid: number };

// The scene's air as the step meets it here: its askings are kept for the scene's side, which
// has the air stepped, and that side's answers handed out
class AirRelay implements AirStepper {
  owed = 0;
  draws: Map<number, AirDraw>[] = [];
  ties = new Map<number, AirTie>();
  watched = new Float64Array(6 * 64);
  watches = 0;
  drawn: [number, AirDrawn][] = [];
  exchanged: [number, number][] = [];
  carriers: readonly Identified[] = [];

  watch(box: Box): void {
    if ((this.watches + 1) * 6 > this.watched.length) {
      const grown = new Float64Array(this.watched.length * 2);
      grown.set(this.watched);
      this.watched = grown;
    }
    const at = this.watches++ * 6;
    for (let k = 0; k < 3; k++) {
      this.watched[at + k] = box.center[k] - box.size[k] / 2;
      this.watched[at + 3 + k] = box.center[k] + box.size[k] / 2;
    }
  }

  setTies(ties: ReadonlyMap<unknown, AirTie>): void {
    this.ties = new Map();
    for (const [carrier, tie] of ties) this.ties.set((carrier as Identified).uid, tie);
  }

  addDraws(draws: ReadonlyMap<unknown, AirDraw>): void {
    const step = new Map<number, AirDraw>();
    for (const [carrier, draw] of draws) step.set((carrier as Identified).uid, draw);
    this.draws.push(step);
  }

  // The scene's side has the air pushed and forced
  addPushes(_pushes: Iterable<Push>): void {}

  setForces(_forces: CellForces | undefined): void {}

  takeDrawn(): Map<unknown, AirDrawn> {
    return this.answered(this.drawn);
  }

  takeExchanged(): Map<unknown, number> {
    return this.answered(this.exchanged);
  }

  release(): void {}

  // The answers by the carriers they are for; one for a carrier that is gone is dropped
  private answered<T>(answers: [number, T][]): Map<unknown, T> {
    const found = new Map<unknown, T>();
    if (answers.length === 0) return found;
    const byUid = new Map<number, Identified>();
    for (const carrier of this.carriers) byUid.set(carrier.uid, carrier);
    for (const [uid, answer] of answers) {
      const carrier = byUid.get(uid);
      if (carrier) found.set(carrier, answer);
    }
    answers.length = 0;
    return found;
  }
}

/**
 * A scene's reactions on a thread of their own: the reacting props of its fields, stepped
 * in a copy of the scene's air, by what the scene's side sends (ReactionInput: the calls on the
 * props, the air's answers, the time to step) and for what it is sent back (ReactionOutput: the
 * props' rows, what they gave the air and asked of it). The air itself is stepped on the scene's
 * side.
 */
export class ReactionWorld {
  private rules: Rules | undefined;
  private readonly step = new ReactionStep();
  private readonly fields = new Map<string, PropBodies>();
  private series = 0;
  private air: Air | undefined;
  private grid: AirGrid | undefined;
  private readonly relay = new AirRelay();
  private scene: ReactionScene | undefined;
  private readonly carriers: Identified[] = [];
  private changed = new Float64Array(3 * 256);

  run(input: ReactionInput): ReactionOutput {
    if (input.content) {
      this.rules = compileRules(input.content);
      this.fields.clear();
      this.air = undefined;
      this.scene = undefined;
    }
    const rules = this.rules;
    if (!rules) throw new Error('reaction world: no rules were sent');
    const air = this.airOf(rules, input);
    const { relay } = this;
    const scene = (this.scene ??= {
      rules,
      medium: input.medium,
      timeScale: 1,
      paused: false,
      windDirection: input.windDirection,
      contacts: [],
      exposures: [],
      sights: [],
      gas: undefined,
      air,
      pushes: [],
      forces: undefined,
      airField: relay,
      enclosure: { temperature: 293.15, conductance: 0 },
      basin: undefined,
      simulatedAir: () => relay,
    });
    scene.medium = input.medium;
    scene.windDirection = input.windDirection;
    scene.air = air;

    const outputs: FieldOutput[] = [];
    const carriers = this.carriers;
    carriers.length = 0;
    for (const field of input.fields) {
      let props = this.fields.get(field.id);
      if (field.matter) {
        props = new PropBodies(rules, field.matter, this.series++);
        this.fields.set(field.id, props);
      }
      if (!props) throw new Error(`reaction world: the field ${field.id} was never described`);
      props.ambient = field.ambient;
      replayPropCalls(props, field.calls, field.count);
      props.applied = field.applied;
      props.prepare(input.span);
      for (const prop of props.carriers) carriers.push(prop);
    }
    relay.carriers = carriers;
    relay.drawn = input.drawn;
    relay.exchanged = input.exchanged;
    relay.draws = [];
    relay.watches = 0;

    if (input.span > 0) this.step.update(scene, carriers, undefined, input.span);

    for (const field of input.fields) {
      const props = this.fields.get(field.id)!;
      if (field.rows) props.rows = field.rows;
      props.report();
      outputs.push({
        id: field.id,
        rows: props.rows,
        count: props.count,
        reported: props.reported,
        burnt: props.burnt.splice(0),
        calls: field.calls,
      });
      // The rows go with the output
      props.rows = new Float64Array(0);
    }
    relay.carriers = [];
    carriers.length = 0;

    let changes = 0;
    air.changes.split().forEach((cell, slot, value) => {
      if ((changes + 1) * 3 > this.changed.length) {
        const grown = new Float64Array(this.changed.length * 2);
        grown.set(this.changed);
        this.changed = grown;
      }
      this.changed[changes * 3] = cell;
      this.changed[changes * 3 + 1] = slot;
      this.changed[changes * 3 + 2] = value;
      changes++;
    });
    const { ledger } = air;
    const output: ReactionOutput = {
      fields: outputs,
      air: {
        origin: [air.origin[0], air.origin[1], air.origin[2]],
        changed: this.changed.slice(0, changes * 3),
        changes,
        heat: ledger.heat,
        deposited: ledger.deposited.slice(),
        depositedEnthalpy: ledger.depositedEnthalpy,
        unmet: ledger.unmet.slice(),
        draws: relay.draws,
        ties: relay.ties,
        watched: relay.watched.slice(0, relay.watches * 6),
        watches: relay.watches,
      },
    };
    ledger.heat = 0;
    ledger.deposited.fill(0);
    ledger.depositedEnthalpy = 0;
    ledger.unmet.fill(0);
    return output;
  }

  // The copy of the scene's air the props are stepped in, brought up to what the scene's holds
  private airOf(rules: Rules, input: ReactionInput): Air {
    const { grid, origin, wind, reservoir } = input.air;
    if (grid) {
      this.grid = grid;
      this.air = createAirGrid(rules, {
        size: grid.size,
        cellSize: grid.cellSize,
        open: grid.open,
        // The atmosphere comes with every input
        atmosphere: { temperature: 293.15, pressure: 101325, composition: {} },
      });
    }
    const air = this.air;
    const shared = this.grid;
    if (!air || !shared) throw new Error('reaction world: no air was sent');
    for (const s of air.gases) {
      const from = s * air.cells;
      air.masses.set(shared.masses.subarray(from, from + air.cells), from);
    }
    air.enthalpy.set(shared.enthalpy);
    air.u.set(shared.u);
    air.v.set(shared.v);
    air.w.set(shared.w);
    for (let k = 0; k < 3; k++) {
      air.origin[k] = origin[k];
      air.wind[k] = wind[k];
    }
    Object.assign(air.reservoir, reservoir);
    return air;
  }
}
