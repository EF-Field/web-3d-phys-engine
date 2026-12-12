import { fieldOf, type FieldJob, type FieldProgram } from '@renderer/frame/fields';
import type { Rules } from '../core/rules';
import { settleAir, type Air } from '../air/air';
import { airStableStep } from '../air/step';
import { type AirDraw, type AirDrawn, gatherDraws, gatherUses, shareDrawn } from '../air/draws';
import { gatherPushes, type Push } from '../air/momentum';
import { type CellForces, forcedSpeed } from '../air/forces';
import type { AirTie } from '../air/ties';
import { entered, moveCells, slideAir, slideFallen } from '../air/window';
import { evenStep } from '../solver/pipes';
import { AIR_TOTALS, airParams, airProgram, gasField, gasReference } from './airProgram';

// Steps a frame asks of the GPU at most; time owed past them waits for the next frame
const MAX_STEPS = 64;

/** What the air conserves, per cell: kg of each gas (its droplets too) and J. */
interface Conserved {
  masses: Float64Array;
  energy: Float64Array;
}

/**
 * An air grid whose step the GPU takes. The GPU's state is the air; the `Air` here is its
 * mirror, some frames old, which the bodies and the ground sample and deposit into as they
 * would the air itself (`sampleAir`, `depositIntoAir`, `giveToAir`, `drainFallen`).
 *
 * What they do to it goes to the GPU as what it is, a change of each gas's mass and of the
 * energy, found by comparing the mirror with what the GPU was last told. A copy read back was
 * taken before the changes of the frames since, so those are put on top of it again before it
 * replaces the mirror (the scheme of `SurfaceField`).
 */
export class AirField<K = unknown> {
  // s of the air's time the GPU has not been asked for
  owed = 0;

  readonly program: FieldProgram;
  // K the kernels count enthalpy from, and each gas's J/kg there
  private readonly reference: number;
  private readonly references: number[];
  private sent?: Conserved;
  private pending: { frame: number; change: Conserved }[] = [];
  // s each frame had the GPU step, of the frames the mirror's copy does not cover yet: the
  // GPU's velocities run that far ahead of the mirror's
  private stepped: { frame: number; time: number }[] = [];
  // The ties as set for the frames to come, and those of each frame stepped since the frame
  // the last copy came back for: what the copy's sums cover
  private ties: ReadonlyMap<K, AirTie> = new Map();
  // and the draws each frame sent
  private log: {
    frame: number;
    span: number;
    ties: ReadonlyMap<K, AirTie>;
    draws: [K, AirDraw][];
  }[] = [];
  // Draws not sent yet, and what the read-backs say the bodies got and they have not taken
  private draws: [K, AirDraw][] = [];
  private pushes: Push[] = [];
  // The most a face gained (m/s) from the pushes sent, by the frame they went with, until a
  // copy holds them
  private pushed: { frame: number; gain: number }[] = [];
  private drawn = new Map<K, AirDrawn>();
  // Cells the window moved by since the last frame, and the moves sent by the frame they went
  // with, until a copy holds them
  private moved: [number, number] = [0, 0];
  private shifts: { frame: number; dx: number; dz: number }[] = [];
  // The forces acting from now on, and whether the GPU has been told them
  private forces?: CellForces;
  private forcesSent = true;
  private covered = 0;
  // J into each tied body, read back and not yet taken
  private exchanged = new Map<K, number>();
  private frames = 0;
  private worked = 0;
  private seen = 0;
  private epoch = 0;

  constructor(
    private readonly rules: Rules,
    readonly air: Air,
  ) {
    if (air.cells < 2) throw new Error('air field: a grid of one cell has no flow to step');
    this.program = airProgram(rules, air);
    this.reference = air.reservoir.temperature;
    this.references = gasReference(rules, air, this.reference);
  }

  /** The mirror was stepped on its own: the GPU's state is void and is sent anew. */
  release(): void {
    this.sent = undefined;
    this.pending = [];
    this.stepped = [];
    this.log = [];
    this.draws = [];
    this.pushes = [];
    this.pushed = [];
    this.moved = [0, 0];
    this.shifts = [];
    this.forcesSent = !this.forces;
    this.owed = 0;
    this.epoch++;
  }

  /**
   * Move the air's window by (dx, dz) cells along the ground (`shiftAir`), from the next frame
   * on. The mirror moves at once, so whatever samples it or deposits into it finds the grid
   * where it now lies; the cells it came to cover show the atmosphere until a copy holds them.
   * Forces are the cells' and are to be set again for the grid's new place.
   */
  shift(dx: number, dz: number): void {
    if (dx === 0 && dz === 0) return;
    const { air } = this;
    const { nx, ny, nz, cells, gases, reservoir, ledger } = air;
    if (!air.open.sides) throw new Error('air field: a grid closed at its sides cannot move');
    const volume = air.cellSize ** 3 / reservoir.volume;
    const move = (values: Float64Array, fill: number) =>
      moveCells(values, nx, ny, nz, dx, dz, fill);
    const conserved = (part: Conserved, fresh: boolean) => {
      gases.forEach((s, k) =>
        move(
          part.masses.subarray(k * cells, (k + 1) * cells),
          fresh ? reservoir.masses[s] * volume : 0,
        ),
      );
      move(part.energy, fresh ? reservoir.enthalpy * volume : 0);
    };
    if (this.sent) {
      // What the mirror took in the cells left behind never reaches the GPU: it went out with
      // them
      const unsent = this.changeSince(this.sent);
      if (unsent) {
        for (let z = 0; z < nz; z++) {
          for (let x = 0; x < nx; x++) {
            if (!entered(nx, nz, x, z, -dx, -dz)) continue;
            for (let y = 0; y < ny; y++) {
              const c = x + nx * (y + ny * z);
              gases.forEach((s, k) => (ledger.boundary[s] -= unsent.masses[k * cells + c]));
              ledger.boundaryEnthalpy -= unsent.energy[c];
            }
          }
        }
      }
      conserved(this.sent, true);
    }
    for (const { change } of this.pending) conserved(change, false);
    slideAir(air, dx, dz);
    slideFallen(air, dx, dz);
    air.origin[0] += dx * air.cellSize;
    air.origin[2] += dz * air.cellSize;
    const tied = (ties: ReadonlyMap<K, AirTie>) =>
      new Map([...ties].map(([key, tie]) => [key, this.movedTie(tie, dx, dz)]));
    this.ties = tied(this.ties);
    for (const entry of this.log) entry.ties = tied(entry.ties);
    this.moved[0] += dx;
    this.moved[1] += dz;
  }

  // A tie as it reads once the window moved: its cells by their new indices, less those left
  private movedTie(tie: AirTie, dx: number, dz: number): AirTie {
    const { nx, ny, nz } = this.air;
    const cells: number[] = [];
    const conductances: number[] = [];
    tie.cells.forEach((c, k) => {
      const x = (c % nx) - dx;
      const z = Math.floor(c / (nx * ny)) - dz;
      if (x < 0 || x >= nx || z < 0 || z >= nz) return;
      cells.push(c - dx - nx * ny * dz);
      conductances.push(tie.conductances[k]);
    });
    return { cells, conductances, temperature: tie.temperature };
  }

  /**
   * The bodies tied to the air from the next frame on (see `air/ties.ts`): the GPU solves their
   * exchange with each cell as it stands every step, and `takeExchanged` says what they got.
   */
  setTies(ties: ReadonlyMap<K, AirTie>): void {
    this.ties = ties;
  }

  /**
   * Gas the bodies take out of the cells over the next frame (added to what is not sent yet):
   * the GPU takes it at the cells' state as it stands then, and `takeDrawn` says what they got.
   */
  addDraws(draws: ReadonlyMap<K, AirDraw>): void {
    for (const entry of draws) this.draws.push(entry);
  }

  /** N·s given to the air at the start of the next frame (added to what is not sent yet). */
  addPushes(pushes: Iterable<Push>): void {
    for (const push of pushes) this.pushes.push(push);
  }

  /**
   * The magic forces (air/forces.ts) acting from the next frame on, until set again; undefined
   * when none do.
   */
  setForces(forces: CellForces | undefined): void {
    if (forces === this.forces) return;
    if (!forces && !this.forces) return;
    this.forces = forces;
    this.forcesSent = false;
  }

  /** What each drawing body got, kg and J, over the frames read back since the last call. */
  takeDrawn(): Map<K, AirDrawn> {
    const drawn = this.drawn;
    this.drawn = new Map();
    return drawn;
  }

  /** J that went into each tied body over the steps read back since the last call. */
  takeExchanged(): Map<K, number> {
    const exchanged = this.exchanged;
    this.exchanged = new Map();
    return exchanged;
  }

  /** The frame's job: the mirror's changes and the time owed. */
  frame(entityId: number): FieldJob | undefined {
    const { air, program } = this;
    const { cells } = air;
    const frame = ++this.frames;
    const write = new Map<string, Float32Array>();
    const count = air.gases.length;

    const upload = !this.sent;
    if (!this.sent) {
      for (const name of program.fields) write.set(name, new Float32Array(cells));
      this.upload(write);
      this.sent = this.conserved();
      this.covered = frame;
      this.moved = [0, 0];
    } else {
      const change = this.changeSince(this.sent);
      if (change) {
        for (let k = 0; k < count; k++) {
          write.set(
            gasField('add', k),
            Float32Array.from(change.masses.subarray(k * cells, (k + 1) * cells)),
          );
        }
        const heat = new Float32Array(cells);
        for (let c = 0; c < cells; c++) {
          let relative = change.energy[c];
          for (let k = 0; k < count; k++) {
            relative -= change.masses[k * cells + c] * this.references[k];
          }
          heat[c] = relative;
        }
        write.set('addHeat', heat);
        this.pending.push({ frame, change });
        this.sent = this.conserved();
      }
    }

    // The mirror shows the flow as the GPU's step balanced it, never a push as it was given:
    // the pushes on their way only bound the flow the steps are sized for
    if (this.pushes.length > 0) {
      const gained = gatherPushes(air, this.pushes);
      ['pushX', 'pushY', 'pushZ'].forEach((name, axis) => {
        write.set(name, Float32Array.from(gained.subarray(axis * cells, (axis + 1) * cells)));
      });
      let gain = 0;
      for (let i = 0; i < gained.length; i++) gain = Math.max(gain, Math.abs(gained[i]));
      this.pushed.push({ frame, gain });
      this.pushes = [];
    }

    if (!this.forcesSent) {
      const forces = this.forces;
      const axes = (names: string[], values: Float64Array | undefined) => {
        names.forEach((name, axis) => {
          write.set(
            name,
            values
              ? Float32Array.from(values.subarray(axis * cells, (axis + 1) * cells))
              : new Float32Array(cells),
          );
        });
      };
      axes(['forceX', 'forceY', 'forceZ'], forces?.acceleration);
      axes(['driveX', 'driveY', 'driveZ'], forces?.drive);
      axes(['relax'], forces?.relax);
      axes(['sink'], forces?.sink);
      this.forcesSent = true;
    }

    let steps = 0;
    let dt = 0;
    if (this.owed > 0) {
      // The velocities these steps will meet are those of the mirror, run on by what the GPU
      // stepped since its copy and by this frame's own time
      let lead = this.owed;
      for (const { time } of this.stepped) lead += time;
      const gain =
        this.pushed.reduce((sum, push) => sum + push.gain, 0) +
        (this.forces ? forcedSpeed(air, this.forces, lead) : 0);
      dt = evenStep(this.owed, airStableStep(air, lead, gain));
      steps = dt > 0 ? Math.min(MAX_STEPS, Math.round(this.owed / dt)) : 0;
      this.owed = Math.max(0, this.owed - steps * dt);
      if (steps > 0) this.stepped.push({ frame, time: steps * dt });
    }
    if (steps > 0) this.writeTies(write);
    const draws = this.draws;
    if (draws.length > 0) {
      const demand = gatherDraws(
        air,
        draws.map(([, draw]) => draw),
      );
      for (let k = 0; k < count; k++) {
        write.set(
          gasField('draw', k),
          Float32Array.from(demand.subarray(k * cells, (k + 1) * cells)),
        );
      }
      // What the oxidant drawn is used for where it is taken, counted from the reference: the
      // gases made come in from theirs, and the oxidant used up leaves its own behind
      const uses = gatherUses(
        air,
        draws.map(([, draw]) => draw),
      );
      if (uses.gas >= 0) {
        const share = new Float32Array(cells);
        const heat = new Float32Array(cells);
        for (let c = 0; c < cells; c++) {
          const asked = demand[uses.gas * cells + c];
          share[c] = asked > 0 ? uses.used[c] / asked : 0;
          let relative = uses.heat[c] + uses.enthalpy[c] + uses.used[c] * this.references[uses.gas];
          for (let k = 0; k < count; k++) {
            relative -= uses.masses[k * cells + c] * this.references[k];
          }
          heat[c] = relative;
        }
        write.set('useShare', share);
        write.set('useHeat', heat);
        for (let k = 0; k < count; k++) {
          write.set(
            gasField('use', k),
            Float32Array.from(uses.masses.subarray(k * cells, (k + 1) * cells)),
          );
        }
      }
      this.draws = [];
    }
    if (steps > 0 || draws.length > 0) {
      this.log.push({ frame, span: steps * dt, ties: this.ties, draws });
    }
    const shift = this.moved;
    const shifted = shift[0] !== 0 || shift[1] !== 0;
    if (shifted) {
      this.shifts.push({ frame, dx: shift[0], dz: shift[1] });
      this.moved = [0, 0];
    }
    if (steps > 0 || write.size > 0 || shifted) this.worked = frame;
    else if (this.seen > this.worked) return undefined;

    const { epoch } = this;
    const clear = [
      ...Array.from({ length: count }, (_, k) => gasField('edge', k)),
      ...Array.from({ length: count }, (_, k) => gasField('short', k)),
      ...Array.from({ length: count }, (_, k) => gasField('drawn', k)),
      ...Array.from({ length: count }, (_, k) => gasField('drawnHeat', k)),
      ...AIR_TOTALS,
    ];
    return {
      entityId,
      key: 'air',
      program,
      cells,
      params: airParams(air, steps, dt, this.reference, this.references, shift),
      rearrange: shifted,
      write,
      steps,
      readback: upload
        ? undefined
        : {
            clear,
            done: (state) => {
              if (epoch === this.epoch) this.receive(state, frame);
            },
          },
    };
  }

  // The mirror's conserved quantities
  private conserved(): Conserved {
    const { air } = this;
    const { cells } = air;
    const masses = new Float64Array(air.gases.length * cells);
    const energy = new Float64Array(cells);
    air.gases.forEach((s, k) => {
      for (let c = 0; c < cells; c++) {
        masses[k * cells + c] = air.masses[s * cells + c] + air.condensed[s * cells + c];
      }
    });
    for (let c = 0; c < cells; c++) energy[c] = air.enthalpy[c] + air.condensedEnthalpy[c];
    return { masses, energy };
  }

  private changeSince(base: Conserved): Conserved | undefined {
    const now = this.conserved();
    let any = false;
    for (const part of ['masses', 'energy'] as const) {
      for (let i = 0; i < now[part].length; i++) {
        now[part][i] -= base[part][i];
        any ||= now[part][i] !== 0;
      }
    }
    return any ? now : undefined;
  }

  // The whole state into the kernels' fields
  private upload(write: Map<string, Float32Array>): void {
    const { air, references } = this;
    const { nx, ny, nz, cells } = air;
    const water = air.gases.indexOf(air.vapour);
    const heat = write.get('heat')!;
    const dropHeat = write.get('dropHeat')!;
    const drops = write.get('drops')!;
    air.gases.forEach((s, k) => {
      write.get(gasField('mass', k))!.set(air.masses.subarray(s * cells, (s + 1) * cells));
      if (k !== water) return;
      for (let c = 0; c < cells; c++) {
        drops[c] = air.condensed[s * cells + c];
        dropHeat[c] = air.condensedEnthalpy[c] - air.condensed[s * cells + c] * references[k];
      }
    });
    // Counted from the reference in f64, rounded once
    for (let c = 0; c < cells; c++) {
      let relative = air.enthalpy[c];
      air.gases.forEach((s, k) => (relative -= air.masses[s * cells + c] * references[k]));
      heat[c] = relative;
    }
    const east = write.get('east')!;
    const top = write.get('top')!;
    const north = write.get('north')!;
    const west = write.get('west')!;
    const south = write.get('south')!;
    for (let z = 0; z < nz; z++) {
      for (let y = 0; y < ny; y++) {
        for (let x = 0; x < nx; x++) {
          const c = x + nx * (y + ny * z);
          east[c] = air.u[x + 1 + (nx + 1) * (y + ny * z)];
          top[c] = air.v[x + nx * (y + 1 + (ny + 1) * z)];
          north[c] = air.w[x + nx * (y + ny * (z + 1))];
          west[c] = x === 0 ? air.u[(nx + 1) * (y + ny * z)] : 0;
          south[c] = z === 0 ? air.w[x + nx * y] : 0;
        }
      }
    }
    write.get('phi')!.set(air.pressure);
  }

  // The ties summed per cell into the kernels' fields, temperatures from the reference
  private writeTies(write: Map<string, Float32Array>): void {
    const { cells } = this.air;
    const conductance = new Float32Array(cells);
    const weighted = new Float32Array(cells);
    for (const tie of this.ties.values()) {
      tie.cells.forEach((c, k) => {
        conductance[c] += tie.conductances[k];
        weighted[c] += tie.conductances[k] * (tie.temperature - this.reference);
      });
    }
    write.set('tieConductance', conductance);
    write.set('tieWeighted', weighted);
  }

  // What the ties and draws of the frames a copy covers gave each body
  private receiveLog(read: (name: string) => Float32Array, frame: number): void {
    const frames = this.log.filter((f) => f.frame >= this.covered && f.frame < frame);
    this.log = this.log.filter((f) => f.frame >= frame);
    this.covered = frame;
    this.receiveDraws(
      read,
      frames.flatMap((f) => f.draws),
    );
    this.receiveTies(read, frames);
  }

  // As `shareDrawn`, the kernels' sums of what they took made absolute; the mirror's books
  // take it as the CPU's `drawFromAir` does
  private receiveDraws(read: (name: string) => Float32Array, draws: [K, AirDraw][]): void {
    if (draws.length === 0) return;
    const { air, references } = this;
    const { cells, gases, ledger } = air;
    const demand = gatherDraws(
      air,
      draws.map(([, draw]) => draw),
    );
    const uses = gatherUses(
      air,
      draws.map(([, draw]) => draw),
    );
    const taken = new Float64Array(demand.length);
    const heat = new Float64Array(demand.length);
    gases.forEach((s, k) => {
      const mass = read(gasField('drawn', k));
      const relative = read(gasField('drawnHeat', k));
      for (let c = 0; c < cells; c++) {
        const i = k * cells + c;
        taken[i] = mass[c];
        // What is used up in the cell left nothing but its mass, and what a use is not served
        // does not happen
        const carried = k === uses.gas && demand[i] > 0 ? 1 - uses.used[c] / demand[i] : 1;
        heat[i] = relative[c] + mass[c] * carried * references[k];
        ledger.deposited[s] -= taken[i];
        ledger.depositedEnthalpy -= heat[i];
        if (demand[i] > taken[i]) ledger.unmet[s] += (demand[i] - taken[i]) * carried;
      }
    });
    if (uses.gas >= 0) {
      for (let c = 0; c < cells; c++) {
        const asked = demand[uses.gas * cells + c];
        if (!(asked > 0)) continue;
        const served = taken[uses.gas * cells + c] / asked;
        ledger.heat += uses.heat[c] * served;
        ledger.depositedEnthalpy += uses.enthalpy[c] * served;
        gases.forEach((s, k) => {
          ledger.deposited[s] += uses.masses[k * cells + c] * served;
        });
      }
    }
    for (const [key, got] of shareDrawn(air, draws, demand, taken, heat)) {
      const into = this.drawn.get(key);
      if (!into) {
        this.drawn.set(key, got);
        continue;
      }
      into.enthalpy += got.enthalpy;
      into.draws += got.draws;
      for (const [substance, mass] of got.asked) {
        into.asked.set(substance, (into.asked.get(substance) ?? 0) + mass);
      }
      for (const [substance, mass] of got.masses) {
        into.masses.set(substance, (into.masses.get(substance) ?? 0) + mass);
      }
    }
  }

  // What the ties of the frames a copy covers gave each body: as `tieExchange`, with each
  // body's conductance into a cell averaged over the frames by their time
  private receiveTies(
    read: (name: string) => Float32Array,
    frames: { span: number; ties: ReadonlyMap<K, AirTie> }[],
  ): void {
    const { cells } = this.air;
    const heat = read('tieHeat');
    for (let c = 0; c < cells; c++) this.air.ledger.heat += heat[c];
    let span = 0;
    for (const f of frames) span += f.span;
    if (!(span > 0)) return;
    const integral = read('tieTime');
    // Per body and cell: ∫G·(T_body − T_ref) dt, and ∫G dt
    const tied = new Map<K, Map<number, { drive: number; weight: number }>>();
    for (const f of frames) {
      for (const [key, tie] of f.ties) {
        let perCell = tied.get(key);
        if (!perCell) tied.set(key, (perCell = new Map()));
        tie.cells.forEach((c, k) => {
          const entry = perCell!.get(c) ?? { drive: 0, weight: 0 };
          entry.drive += tie.conductances[k] * (tie.temperature - this.reference) * f.span;
          entry.weight += tie.conductances[k] * f.span;
          perCell!.set(c, entry);
        });
      }
    }
    const given = new Float64Array(cells);
    const conductance = new Float64Array(cells);
    const got = new Map<K, number>();
    for (const [key, perCell] of tied) {
      let into = 0;
      for (const [c, { drive, weight }] of perCell) {
        const part = drive - (weight / span) * integral[c];
        into -= part;
        given[c] += part;
        conductance[c] += weight;
      }
      got.set(key, into);
    }
    for (const [key, perCell] of tied) {
      let into = got.get(key)!;
      for (const [c, { weight }] of perCell) {
        into -= ((heat[c] - given[c]) * weight) / conductance[c];
      }
      this.exchanged.set(key, (this.exchanged.get(key) ?? 0) + into);
    }
  }

  // The mirror's velocities and pressure correction from a copy
  private loadFlow(read: (name: string) => Float32Array): void {
    const { air } = this;
    const { nx, ny, nz } = air;
    const east = read('east');
    const top = read('top');
    const north = read('north');
    const west = read('west');
    const south = read('south');
    for (let z = 0; z < nz; z++) {
      for (let y = 0; y < ny; y++) {
        for (let x = 0; x < nx; x++) {
          const c = x + nx * (y + ny * z);
          air.u[x + 1 + (nx + 1) * (y + ny * z)] = east[c];
          air.v[x + nx * (y + 1 + (ny + 1) * z)] = top[c];
          air.w[x + nx * (y + ny * (z + 1))] = north[c];
          if (x === 0) air.u[(nx + 1) * (y + ny * z)] = west[c];
          if (z === 0) air.w[x + nx * y] = south[c];
        }
      }
    }
    air.pressure.set(read('phi'));
  }

  // A copy of the GPU's state, taken ahead of frame `frame`'s deposits and steps
  private receive(state: Float32Array, frame: number): void {
    const { air, program, references, sent } = this;
    if (!sent || frame <= this.seen) return;
    this.seen = frame;
    const { nx, ny, nz, cells, gases, ledger } = air;
    const read = (name: string) => fieldOf(program, cells, state, name);
    // The copy was taken before the window's moves of the frames since: the sums it holds per
    // cell are read where those cells lie now, and what the cells left behind were owed is
    // closed through the boundary, as the kernel closes its own
    this.shifts = this.shifts.filter((shift) => shift.frame >= frame);
    const shifts = this.shifts;
    const local = (name: string): Float32Array => {
      if (shifts.length === 0) return read(name);
      const values = read(name).slice();
      for (const { dx, dz } of shifts) moveCells(values, nx, ny, nz, dx, dz, 0);
      return values;
    };
    const left = (name: string): number => {
      if (shifts.length === 0) return 0;
      const before = read(name);
      const after = local(name);
      let sum = 0;
      for (let c = 0; c < cells; c++) sum += before[c] - after[c];
      return sum;
    };
    const unsent = this.changeSince(sent);
    const water = gases.indexOf(air.vapour);

    // The mirror becomes the copy, its gases all vapour until it is settled again
    const heat = read('heat');
    const dropHeat = read('dropHeat');
    const drops = read('drops');
    for (let c = 0; c < cells; c++) {
      air.enthalpy[c] = heat[c] + dropHeat[c];
      air.condensedEnthalpy[c] = 0;
    }
    gases.forEach((s, k) => {
      const mass = read(gasField('mass', k));
      for (let c = 0; c < cells; c++) {
        const total = mass[c] + (k === water ? drops[c] : 0);
        air.masses[s * cells + c] = total;
        air.condensed[s * cells + c] = 0;
        air.enthalpy[c] += total * references[k];
      }
    });
    // Then the changes the copy does not hold yet: those sent since, and those not yet sent
    this.pending = this.pending.filter((deposit) => deposit.frame >= frame);
    this.stepped = this.stepped.filter((stepped) => stepped.frame >= frame);
    this.receiveLog(local, frame);
    gases.forEach((s, k) => {
      const mass = left(gasField('drawn', k));
      ledger.boundary[s] -= mass;
      ledger.boundaryEnthalpy -= left(gasField('drawnHeat', k)) + mass * references[k];
    });
    ledger.boundaryEnthalpy += left('tieHeat');
    this.loadFlow(read);
    for (const { dx, dz } of shifts) slideAir(air, dx, dz);
    const later = [...this.pending.map((deposit) => deposit.change), ...(unsent ? [unsent] : [])];
    for (const change of later) {
      // As the deposit kernel takes them: a cell gives up no more than it holds, and the copy
      // may hold less than the mirror the change was made on
      gases.forEach((s, k) => {
        for (let c = 0; c < cells; c++) {
          const i = s * cells + c;
          air.masses[i] = Math.max(0, air.masses[i] + change.masses[k * cells + c]);
        }
      });
      for (let c = 0; c < cells; c++) air.enthalpy[c] += change.energy[c];
    }

    this.pushed = this.pushed.filter((push) => push.frame >= frame);

    const total = (name: string): number => {
      const values = read(name);
      let sum = 0;
      for (let c = 0; c < cells; c++) sum += values[c];
      return sum;
    };
    let edgeEnthalpy = total('edgeHeat');
    gases.forEach((s, k) => {
      const edge = total(gasField('edge', k));
      ledger.boundary[s] += edge;
      edgeEnthalpy += edge * references[k];
      // A deposit took more than the cell held: the kernel left the cell at none, so the air
      // holds that much more than the books, at the reference
      const short = total(gasField('short', k));
      ledger.deposited[s] += short;
      ledger.depositedEnthalpy += short * references[k];
    });
    ledger.boundaryEnthalpy += edgeEnthalpy;
    if (water >= 0) {
      const s = gases[water];
      const fallen = local('fallen');
      const fallenHeat = local('fallenHeat');
      const gone = left('fallen');
      ledger.boundary[s] -= gone;
      ledger.boundaryEnthalpy -= left('fallenHeat') + gone * references[water];
      const columns = nx * nz;
      let mass = 0;
      let enthalpy = 0;
      for (let z = 0; z < nz; z++) {
        for (let x = 0; x < nx; x++) {
          const c = x + nx * ny * z;
          const column = x + nx * z;
          const heatOf = fallenHeat[c] + fallen[c] * references[water];
          air.fallen[s * columns + column] += fallen[c];
          air.fallenEnthalpy[column] += heatOf;
          mass += fallen[c];
          enthalpy += heatOf;
        }
      }
      ledger.fallen[s] += mass;
      ledger.fallenEnthalpy += enthalpy;
    }

    settleAir(this.rules, air);
    // What the mirror now holds is what the GPU holds plus the later changes
    this.sent = this.conserved();
    if (unsent) {
      for (let i = 0; i < unsent.masses.length; i++) this.sent.masses[i] -= unsent.masses[i];
      for (let i = 0; i < unsent.energy.length; i++) this.sent.energy[i] -= unsent.energy[i];
    }
  }
}
