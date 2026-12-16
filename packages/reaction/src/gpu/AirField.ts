import {
  fieldOf,
  type FieldJob,
  type FieldProgram,
  type FieldReadback,
  type FieldTiles,
} from '@renderer/frame/fields';
import type { FieldMedium } from '@renderer/frame/fields';
import type { Box } from '../core/geometry';
import type { Rules } from '../core/rules';
import { fillWithAtmosphere, settleAirCells, type Air } from '../air/air';
import { airStableStep } from '../air/step';
import { type AirDraw, type AirDrawn, gatherDraws, gatherUses, shareDrawn } from '../air/draws';
import { gatherPushes, type Push } from '../air/momentum';
import { type CellForces, forcedSpeed } from '../air/forces';
import { AIR_TILE, AIR_TILE_CELLS, type AirChanges, movedCell, TileSet } from '../air/tiles';
import type { AirTie } from '../air/ties';
import { moveCells, moveOrigin, slideAir, slideFallen, slideFlow } from '../air/window';
import { owedSteps } from '../solver/pipes';
import { AIR_TOTALS, airParams, airProgram, gasField, gasReference } from './airProgram';

// Steps a frame asks of the GPU at most; time owed past them waits for the next frame
const MAX_STEPS = 64;

// The flow every copy brings, the whole grid of it: what the props and the step's size read
const AIR_FLOW = ['density', 'east', 'top', 'north', 'west', 'south', 'phi'];

/**
 * An air grid whose step the GPU takes. The GPU's state is the air; the `Air` here is its
 * mirror, some frames old. Every copy brings the flow of the whole grid; the gases and the heat
 * come back only for the tiles (air/tiles.ts) something reads them in — the tiles `watch`ed,
 * those of the bodies tied to the air or drawing from it, those changed — and only there is
 * the mirror's gas and heat the GPU's. The bodies and the ground sample and deposit into it as
 * they would the air itself (`sampleAir`, `depositIntoAir`, `giveToAir`, `drainFallen`).
 *
 * What they do to it is recorded where it is done (`addGas`, `addHeat`: `air.changes`) and goes
 * to the GPU as what it is, a change of each gas's mass and of the energy, tile by tile. A copy
 * read back was taken before the changes of the frames since, so those are put on top of it
 * again where it replaces the mirror (the scheme of `SurfaceField`). What the kernels sum for
 * the books comes back summed over the grid.
 */
export class AirField<K = unknown> {
  // s of the air's time the GPU has not been asked for
  owed = 0;
  // Every cell is read: each copy brings the gases and the heat of the whole grid
  watchAll = false;

  readonly program: FieldProgram;
  // K the kernels count enthalpy from, and each gas's J/kg there
  private readonly reference: number;
  private readonly references: number[];
  // The GPU holds the air: it was sent whole since the last release
  private uploaded = false;
  // The changes sent, by the frame they went with, until a copy holds them
  private pending: { frame: number; changes: AirChanges }[] = [];
  // s each frame had the GPU step, of the frames the mirror's copy does not cover yet: the
  // GPU's velocities run that far ahead of the mirror's
  private stepped: { frame: number; time: number }[] = [];
  // The ties as set for the frames to come, and those of each frame stepped since the frame
  // the last copy came back for: what the copy's sums cover
  private ties: ReadonlyMap<K, AirTie> = new Map();
  // The ties the GPU holds, and the tiles they lie in
  private tiesSent?: ReadonlyMap<K, AirTie>;
  private tieTiles: TileSet;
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
  // What each cell's faces gained at most (m/s) from the pushes sent, by the frame they went
  // with, until a copy holds them. Pushes of different frames land on different cells, so the
  // bound on what they add to a face is the most any one cell gained from all of them together,
  // not the sum of each frame's most.
  private pushed: { frame: number; gained: Float32Array }[] = [];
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
  // Tiles read since the last copy was asked for
  private readonly watching: TileSet;
  // Per cell, where a copy being taken in holds it (-1: it holds none)
  private readonly slots: Int32Array;
  private readonly flowFields: readonly string[];
  private readonly sumFields: readonly string[];
  private readonly heatFields: readonly string[];
  private readonly cleared: readonly string[];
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
    const { tiles } = air.changes.tiling;
    this.tieTiles = new TileSet(tiles);
    this.watching = new TileSet(tiles);
    this.slots = new Int32Array(air.cells).fill(-1);
    const perGas = (kind: Parameters<typeof gasField>[0]) =>
      air.gases.map((_, k) => gasField(kind, k));
    this.flowFields = AIR_FLOW;
    this.sumFields = [
      ...perGas('edge'),
      ...perGas('short'),
      ...perGas('drawn'),
      ...perGas('drawnHeat'),
      'edgeHeat',
      'tieHeat',
      'fallen',
      'fallenHeat',
      'shortHeat',
    ];
    this.heatFields = [
      ...perGas('mass'),
      'heat',
      'drops',
      'dropHeat',
      ...perGas('drawn'),
      ...perGas('drawnHeat'),
      'tieHeat',
      'tieTime',
      'fallen',
      'fallenHeat',
    ];
    this.cleared = [
      ...perGas('edge'),
      ...perGas('short'),
      ...perGas('drawn'),
      ...perGas('drawnHeat'),
      ...AIR_TOTALS,
    ];
    // The mirror goes up whole: it holds what was changed in it
    air.changes.release();
  }

  /** The mirror was stepped on its own: the GPU's state is void and is sent anew. */
  release(): void {
    this.uploaded = false;
    for (const { changes } of this.pending) changes.release();
    this.pending = [];
    this.air.changes.release();
    this.stepped = [];
    this.log = [];
    this.draws = [];
    this.pushes = [];
    this.pushed = [];
    this.moved = [0, 0];
    this.shifts = [];
    this.forcesSent = !this.forces;
    this.tiesSent = undefined;
    this.tieTiles.clear();
    this.owed = 0;
    this.epoch++;
  }

  // As the deposit kernel leaves it: a cell holds no less than its gases at 0 K on their lines
  private leastHeat(c: number): void {
    const { air, rules } = this;
    const { cells } = air;
    let least = 0;
    for (const s of air.gases) {
      const substance = rules.substances[s];
      const mass = air.masses[s * cells + c] + air.condensed[s * cells + c];
      least += mass * substance.base[substance.gas];
    }
    const held = air.enthalpy[c] + air.condensedEnthalpy[c];
    if (held < least) air.enthalpy[c] += least - held;
  }

  /**
   * The GPU's air holds a value that is no number: no step takes it out again, and it spreads
   * over the grid in a few. The air starts over as the atmosphere, what that brought in booked
   * as crossing the boundary, and goes up whole with the next frame.
   */
  private restart(frame: number): void {
    const { air } = this;
    console.error(`[air] the GPU's air went non-finite by frame ${frame}: it starts over`);
    const net = fillWithAtmosphere(this.rules, air);
    air.gases.forEach((s) => (air.ledger.boundary[s] += net.masses[s]));
    air.ledger.boundaryEnthalpy += net.enthalpy;
    this.release();
  }

  /**
   * The cells of `box` (m, the air's frame) are read for their gases and heat: the next copy
   * brings them. A reader says so every update it reads.
   */
  watch(box: Box): void {
    const { air } = this;
    const lo = [0, 1, 2].map((k) =>
      Math.floor((box.center[k] - box.size[k] / 2 - air.origin[k]) / air.cellSize),
    );
    const hi = [0, 1, 2].map((k) =>
      Math.floor((box.center[k] + box.size[k] / 2 - air.origin[k]) / air.cellSize),
    );
    air.changes.tiling.addBox(this.watching, lo, hi);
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
    const { gases, ledger } = air;
    if (!air.open.sides) throw new Error('air field: a grid closed at its sides cannot move');
    // What the mirror took in the cells left behind never reaches the GPU: it went out with them
    const uploaded = this.uploaded;
    air.changes.move(dx, dz, (_, slot, value) => {
      if (!uploaded) return;
      if (slot < gases.length) ledger.boundary[gases[slot]] -= value;
      else ledger.boundaryEnthalpy -= value;
    });
    for (const { changes } of this.pending) changes.move(dx, dz);
    slideAir(air, dx, dz);
    slideFallen(air, dx, dz);
    for (const { gained } of this.pushed) moveCells(gained, air.nx, air.ny, air.nz, dx, dz, 0);
    moveOrigin(air, dx, dz);
    const tied = (ties: ReadonlyMap<K, AirTie>) =>
      new Map([...ties].map(([key, tie]) => [key, this.movedTie(tie, dx, dz)]));
    this.ties = tied(this.ties);
    for (const entry of this.log) entry.ties = tied(entry.ties);
    this.moved[0] += dx;
    this.moved[1] += dz;
  }

  // A tie as it reads once the window moved: its cells by their new indices, less those left
  private movedTie(tie: AirTie, dx: number, dz: number): AirTie {
    const { tiling } = this.air.changes;
    const cells: number[] = [];
    const conductances: number[] = [];
    tie.cells.forEach((c, k) => {
      const to = movedCell(tiling, c, dx, dz);
      if (to < 0) return;
      cells.push(to);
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

    const upload = !this.uploaded;
    let changes: AirChanges | undefined;
    if (upload) {
      for (const name of program.fields) write.set(name, new Float32Array(cells));
      this.upload(write);
      air.changes.release();
      this.uploaded = true;
      this.covered = frame;
      this.moved = [0, 0];
      this.tiesSent = undefined;
      this.tieTiles.clear();
    } else if (!air.changes.dirty.empty()) {
      changes = air.changes.split();
      this.pending.push({ frame, changes });
    }

    // The mirror shows the flow as the GPU's step balanced it, never a push as it was given:
    // the pushes on their way only bound the flow the steps are sized for
    if (this.pushes.length > 0) {
      const { gained, taken } = gatherPushes(air, this.pushes);
      write.set('pushTaken', Float32Array.from(taken));
      ['pushX', 'pushY', 'pushZ'].forEach((name, axis) => {
        write.set(name, Float32Array.from(gained.subarray(axis * cells, (axis + 1) * cells)));
      });
      const most = new Float32Array(cells);
      for (let c = 0; c < cells; c++) {
        most[c] = Math.max(
          Math.abs(gained[c]),
          Math.abs(gained[cells + c]),
          Math.abs(gained[2 * cells + c]),
        );
      }
      this.pushed.push({ frame, gained: most });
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
        pushedGain(this.pushed, cells) + (this.forces ? forcedSpeed(air, this.forces, lead) : 0);
      const stable = airStableStep(air, lead, gain);
      // A face of the mirror that is no number, or past any, gives no step: the GPU's air the
      // copy came from is lost
      if (!(stable > 0)) {
        this.restart(frame);
        return undefined;
      }
      ({ steps, dt, owed: this.owed } = owedSteps(this.owed, stable, MAX_STEPS));
      if (steps > 0) this.stepped.push({ frame, time: steps * dt });
    }
    const scatter = this.scatterOf(changes);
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
    if (steps > 0 || write.size > 0 || scatter || shifted) this.worked = frame;
    else if (this.seen > this.worked) return undefined;

    const { epoch } = this;
    const tiles = upload ? undefined : this.readTiles(shift);
    return {
      entityId,
      key: 'air',
      program,
      cells,
      params: airParams(air, steps, dt, this.reference, this.references, shift),
      rearrange: shifted,
      write,
      scatter,
      steps,
      readback: upload
        ? undefined
        : {
            fields: this.flowFields,
            sums: this.sumFields,
            tiles: tiles?.request,
            clear: this.cleared,
            done: (copy) => {
              if (epoch === this.epoch) this.receive(copy, frame, tiles?.list ?? [], shift);
            },
          },
    };
  }

  /**
   * The droplets the air holds as the renderer draws them, a fog in the world: the grid's where
   * the GPU steps it (placed by `placement`), the atmosphere's around it. Drawn while the
   * atmosphere holds droplets or clouds were laid in the grid, so a clear scene pays for no march through empty air; nothing
   * when the content gives the droplets no optics.
   */
  medium(
    entityId: number,
    placement: { unit: number; offset: readonly [number, number, number] },
  ): FieldMedium | undefined {
    const { air } = this;
    if (air.vapour < 0) return undefined;
    if (!air.clouded && !(air.reservoir.condensed[air.vapour] > 0)) return undefined;
    const optics = this.rules.content.plume.optics[this.rules.substances[air.vapour].id];
    if (!optics?.condenses) return undefined;
    const { unit, offset } = placement;
    return {
      entityId,
      key: 'air',
      program: this.program,
      field: 'drops',
      flow: ['east', 'top', 'north'],
      massExtinction: optics.extinction,
      around: air.reservoir.condensed[air.vapour] / air.reservoir.volume,
      albedo: optics.albedo,
      origin: [
        offset[0] + air.origin[0] * unit,
        offset[1] + air.origin[1] * unit,
        offset[2] + air.origin[2] * unit,
      ],
      cellSize: air.cellSize,
      size: [air.nx, air.ny, air.nz],
      unit,
    };
  }

  // The tiles the next copy brings the gases and heat of: those watched since the last copy was
  // asked for, those the ties and draws the copy covers lie in and those changed since, asked
  // for where their cells lay before this frame's move
  private readTiles(
    shift: readonly [number, number],
  ): { list: number[]; request: FieldTiles } | undefined {
    const { air } = this;
    const { tiling } = air.changes;
    const read = new TileSet(tiling.tiles);
    if (this.watchAll) read.fill();
    read.addAll(this.watching);
    this.watching.clear();
    for (const { frame, ties, draws } of this.log) {
      if (frame < this.covered) continue;
      for (const tie of ties.values()) for (const c of tie.cells) read.add(tiling.tileOf(c));
      for (const [, draw] of draws) for (const c of draw.cells) read.add(tiling.tileOf(c));
    }
    for (const { changes } of this.pending) read.addAll(changes.dirty);
    read.addAll(air.changes.dirty);
    const list = read.list();
    if (list.length === 0) return undefined;
    const corners = new Int32Array(list.length * 3);
    list.forEach((tile, t) => {
      const [x, y, z] = tiling.corner(tile);
      corners[3 * t] = x + shift[0];
      corners[3 * t + 1] = y;
      corners[3 * t + 2] = z + shift[1];
    });
    return {
      list,
      request: {
        grid: [air.nx, air.ny, air.nz],
        size: [AIR_TILE, AIR_TILE, AIR_TILE],
        corners,
        fields: this.heatFields,
      },
    };
  }

  // The tiles the frame sets: the changes sent with it, as each gas's kg and the J from the
  // reference, and where the ties changed, their ΣG and ΣG·(T − T_ref) per cell (zero where a
  // tie was and is no more)
  private scatterOf(changes: AirChanges | undefined): FieldJob['scatter'] {
    const { air, references, reference } = this;
    const { tiling } = air.changes;
    const count = air.gases.length;
    const tiesChanged = this.ties !== this.tiesSent;
    const tieTiles = new TileSet(tiling.tiles);
    if (tiesChanged) {
      for (const tie of this.ties.values())
        for (const c of tie.cells) tieTiles.add(tiling.tileOf(c));
    }
    const set = new TileSet(tiling.tiles);
    if (changes) set.addAll(changes.dirty);
    if (tiesChanged) {
      set.addAll(tieTiles);
      set.addAll(this.tieTiles);
    }
    const tiles = set.list();
    if (tiles.length === 0) {
      if (tiesChanged) this.tiesSent = this.ties;
      return undefined;
    }
    const fields: string[] = [];
    if (changes) fields.push(...air.gases.map((_, k) => gasField('add', k)), 'addHeat');
    if (tiesChanged) fields.push('tieConductance', 'tieWeighted');
    const block = tiles.length * AIR_TILE_CELLS;
    const values = new Float32Array(fields.length * block);
    const slotOf = new Int32Array(tiling.tiles).fill(-1);
    tiles.forEach((tile, t) => (slotOf[tile] = t));
    const corners = new Int32Array(tiles.length * 3);
    tiles.forEach((tile, t) => corners.set(tiling.corner(tile), 3 * t));
    if (changes) {
      tiles.forEach((tile, t) => {
        const changed = changes.blockOf(tile);
        if (!changed) return;
        for (let local = 0; local < AIR_TILE_CELLS; local++) {
          const at = t * AIR_TILE_CELLS + local;
          let relative = changed[count * AIR_TILE_CELLS + local];
          for (let k = 0; k < count; k++) {
            const mass = changed[k * AIR_TILE_CELLS + local];
            values[k * block + at] = mass;
            relative -= mass * references[k];
          }
          values[count * block + at] = relative;
        }
      });
    }
    if (tiesChanged) {
      const conductance = (fields.length - 2) * block;
      const weighted = (fields.length - 1) * block;
      for (const tie of this.ties.values()) {
        tie.cells.forEach((c, k) => {
          const at = slotOf[tiling.tileOf(c)] * AIR_TILE_CELLS + tiling.localOf(c);
          values[conductance + at] += tie.conductances[k];
          values[weighted + at] += tie.conductances[k] * (tie.temperature - reference);
        });
      }
      this.tiesSent = this.ties;
      this.tieTiles = tieTiles;
    }
    return {
      grid: [air.nx, air.ny, air.nz],
      size: [AIR_TILE, AIR_TILE, AIR_TILE],
      corners,
      fields,
      values,
    };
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

  // What the ties and draws of the frames a copy covers gave each body
  private receiveLog(
    value: (name: string, c: number) => number,
    frame: number,
  ): {
    drawn: number[];
    drawnHeat: number[];
  } {
    const frames = this.log.filter((f) => f.frame >= this.covered && f.frame < frame);
    this.log = this.log.filter((f) => f.frame >= frame);
    this.covered = frame;
    const booked = this.receiveDraws(
      value,
      frames.flatMap((f) => f.draws),
    );
    this.receiveTies(value, frames);
    return booked;
  }

  // As `shareDrawn`, the kernels' sums of what they took made absolute; the mirror's books
  // take it as the CPU's `drawFromAir` does. Returns per gas the kg and J (from the reference)
  // of the drawn sums it booked
  private receiveDraws(
    value: (name: string, c: number) => number,
    draws: [K, AirDraw][],
  ): { drawn: number[]; drawnHeat: number[] } {
    const { air, references } = this;
    const { cells, gases, ledger } = air;
    const booked = { drawn: gases.map(() => 0), drawnHeat: gases.map(() => 0) };
    if (draws.length === 0) return booked;
    const demand = gatherDraws(
      air,
      draws.map(([, draw]) => draw),
    );
    const uses = gatherUses(
      air,
      draws.map(([, draw]) => draw),
    );
    const drawCells = [...new Set(draws.flatMap(([, draw]) => draw.cells))];
    const taken = new Float64Array(demand.length);
    const heat = new Float64Array(demand.length);
    gases.forEach((s, k) => {
      const mass = gasField('drawn', k);
      const relative = gasField('drawnHeat', k);
      for (const c of drawCells) {
        const i = k * cells + c;
        taken[i] = value(mass, c);
        const relativeHeat = value(relative, c);
        booked.drawn[k] += taken[i];
        booked.drawnHeat[k] += relativeHeat;
        // What is used up in the cell left nothing but its mass, and what a use is not served
        // does not happen
        const carried = k === uses.gas && demand[i] > 0 ? 1 - uses.used[c] / demand[i] : 1;
        heat[i] = relativeHeat + taken[i] * carried * references[k];
        ledger.deposited[s] -= taken[i];
        ledger.depositedEnthalpy -= heat[i];
        if (demand[i] > taken[i]) ledger.unmet[s] += (demand[i] - taken[i]) * carried;
      }
    });
    if (uses.gas >= 0) {
      for (const c of drawCells) {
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
    return booked;
  }

  // What the ties of the frames a copy covers gave each body: as `tieExchange`, with each
  // body's conductance into a cell averaged over the frames by their time
  private receiveTies(
    value: (name: string, c: number) => number,
    frames: { span: number; ties: ReadonlyMap<K, AirTie> }[],
  ): void {
    let span = 0;
    for (const f of frames) span += f.span;
    if (!(span > 0)) return;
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
    const given = new Map<number, number>();
    const conductance = new Map<number, number>();
    const got = new Map<K, number>();
    for (const [key, perCell] of tied) {
      let into = 0;
      for (const [c, { drive, weight }] of perCell) {
        const part = drive - (weight / span) * value('tieTime', c);
        into -= part;
        given.set(c, (given.get(c) ?? 0) + part);
        conductance.set(c, (conductance.get(c) ?? 0) + weight);
      }
      got.set(key, into);
    }
    for (const [key, perCell] of tied) {
      let into = got.get(key)!;
      for (const [c, { weight }] of perCell) {
        // Ties that conduct nothing (a body wholly covered) moved nothing in the cell
        if (!(weight > 0)) continue;
        into -= ((value('tieHeat', c) - given.get(c)!) * weight) / conductance.get(c)!;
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
    air.density.set(read('density'));
  }

  /**
   * A copy of the GPU's state, taken ahead of frame `frame`'s deposits and steps: the whole
   * grid's flow, the sums for the books and the gases and heat of `tiles`, asked for where their
   * cells lay before the frame's move (`shift`).
   */
  private receive(
    copy: FieldReadback,
    frame: number,
    tiles: readonly number[],
    shift: readonly [number, number],
  ): void {
    const { air, program, references, slots } = this;
    if (!this.uploaded || frame <= this.seen) return;
    // Ahead of everything else: what the bodies are told they got must not be of a lost air,
    // which they would hand back to the one that starts over
    if (!finite(copy)) {
      this.restart(frame);
      return;
    }
    this.seen = frame;
    const { nx, ny, nz, cells, gases, ledger } = air;
    const { tiling } = air.changes;
    const count = gases.length;
    const water = gases.indexOf(air.vapour);

    this.shifts = this.shifts.filter((moved) => moved.frame >= frame);

    // The tiles: where each of their cells lies now, -1 for one the window left since and -2
    // for one that lay beyond the grid when the copy was taken
    const later = this.shifts.filter((moved) => moved.frame > frame);
    const block = tiles.length * AIR_TILE_CELLS;
    const placed = new Int32Array(block);
    const here: number[] = [];
    tiles.forEach((tile, t) => {
      const [x, y, z] = tiling.corner(tile);
      for (let local = 0; local < AIR_TILE_CELLS; local++) {
        const j = t * AIR_TILE_CELLS + local;
        let c = tiling.cellAt(x, y, z, local);
        if (c >= 0) {
          const before = tiling.cellAt(x + shift[0], y, z + shift[1], local);
          if (before < 0) c = -2;
        } else {
          c = -2;
        }
        for (const { dx, dz } of later) if (c >= 0) c = movedCell(tiling, c, dx, dz);
        placed[j] = c;
        if (c >= 0) {
          slots[c] = j;
          here.push(c);
        }
      }
    });
    const index = new Map(this.heatFields.map((name, f) => [name, f * block]));
    const value = (name: string, c: number): number => {
      const j = slots[c];
      return j < 0 ? 0 : copy.tiles[index.get(name)! + j];
    };
    // What the copy holds of a field in the cells the window left since
    const left = (name: string): number => {
      const at = index.get(name)!;
      let sum = 0;
      for (let j = 0; j < block; j++) if (placed[j] === -1) sum += copy.tiles[at + j];
      return sum;
    };

    // The mirror becomes the copy there, its gases all vapour until it is settled again
    for (const c of here) {
      const j = slots[c];
      air.enthalpy[c] = copy.tiles[index.get('heat')! + j] + copy.tiles[index.get('dropHeat')! + j];
      air.condensedEnthalpy[c] = 0;
      gases.forEach((s, k) => {
        const total =
          copy.tiles[index.get(gasField('mass', k))! + j] +
          (k === water ? copy.tiles[index.get('drops')! + j] : 0);
        air.masses[s * cells + c] = total;
        air.condensed[s * cells + c] = 0;
        air.enthalpy[c] += total * references[k];
      });
    }
    // Then the changes the copy does not hold yet: those sent since, and those not yet sent. As
    // the deposit kernel takes them: a cell gives up no more than it holds, and the copy may
    // hold less than the mirror the change was made on
    for (const entry of this.pending.filter((sent) => sent.frame < frame)) entry.changes.release();
    this.pending = this.pending.filter((sent) => sent.frame >= frame);
    this.stepped = this.stepped.filter((stepped) => stepped.frame >= frame);
    for (const changes of [...this.pending.map((sent) => sent.changes), air.changes]) {
      changes.forEach((c, slot, change) => {
        if (slots[c] < 0) return;
        if (slot < count) {
          const i = gases[slot] * cells + c;
          air.masses[i] = Math.max(0, air.masses[i] + change);
        } else {
          air.enthalpy[c] += change;
        }
      });
    }
    for (const c of here) this.leastHeat(c);

    const sum = (name: string) => copy.sums[this.sumFields.indexOf(name)];
    const booked = this.receiveLog(value, frame);
    // What the bodies drew in the cells the window left, or where no draw of the frames was,
    // crossed the boundary with them, as the kernel closes its own
    gases.forEach((s, k) => {
      const mass = sum(gasField('drawn', k)) - booked.drawn[k];
      ledger.boundary[s] -= mass;
      ledger.boundaryEnthalpy -=
        sum(gasField('drawnHeat', k)) - booked.drawnHeat[k] + mass * references[k];
    });
    let tieHeat = 0;
    for (const c of here) tieHeat += value('tieHeat', c);
    ledger.heat += tieHeat;
    ledger.boundaryEnthalpy += sum('tieHeat') - tieHeat;

    this.pushed = this.pushed.filter((push) => push.frame >= frame);

    let edgeEnthalpy = sum('edgeHeat');
    gases.forEach((s, k) => {
      const edge = sum(gasField('edge', k));
      ledger.boundary[s] += edge;
      edgeEnthalpy += edge * references[k];
      // A deposit took more than the cell held: the kernel left the cell at none, so the air
      // holds that much more than the books, at the reference
      const short = sum(gasField('short', k));
      ledger.deposited[s] += short;
      ledger.depositedEnthalpy += short * references[k];
    });
    ledger.boundaryEnthalpy += edgeEnthalpy;
    // A deposit took heat the cell did not hold: the air holds that much more than the books
    ledger.depositedEnthalpy += sum('shortHeat');
    if (water >= 0) {
      // Droplets that fell under the cells the copy holds wait there for the ground or a body;
      // those under cells the window left went out with them, and those elsewhere are the
      // ground's at large
      const s = gases[water];
      const columns = nx * nz;
      const gone = left('fallen');
      const goneHeat = left('fallenHeat') + gone * references[water];
      ledger.boundary[s] -= gone;
      ledger.boundaryEnthalpy -= goneHeat;
      for (const c of here) {
        if (Math.floor(c / nx) % ny !== 0) continue;
        const fallen = value('fallen', c);
        if (fallen === 0) continue;
        const column = (c % nx) + nx * Math.floor(c / (nx * ny));
        air.fallen[s * columns + column] += fallen;
        air.fallenEnthalpy[column] += value('fallenHeat', c) + fallen * references[water];
      }
      ledger.fallen[s] += sum('fallen') - gone;
      ledger.fallenEnthalpy += sum('fallenHeat') + sum('fallen') * references[water] - goneHeat;
    }

    settleAirCells(this.rules, air, here);
    for (const c of here) slots[c] = -1;
    // The flow, the density with it, is the copy's over the whole grid, never the settled
    // cells': the copy was taken before the window's moves of the frames since, its own on
    this.loadFlow((name) => fieldOf(program, cells, copy.state, name, copy.first));
    for (const { dx, dz } of this.shifts) slideFlow(air, dx, dz);
  }
}

// Whether every value of a copy is a number: a sum takes on any that is not
function finite({ state, tiles, sums }: FieldReadback): boolean {
  let sum = 0;
  for (const values of [state, tiles, sums]) {
    for (let i = 0; i < values.length; i++) sum += values[i];
  }
  return Number.isFinite(sum);
}

// The most any cell's faces gained (m/s) from all the pushes on their way together
function pushedGain(pushed: readonly { gained: Float32Array }[], cells: number): number {
  if (pushed.length === 0) return 0;
  if (pushed.length === 1) return pushed[0].gained.reduce((most, v) => Math.max(most, v), 0);
  let most = 0;
  for (let c = 0; c < cells; c++) {
    let sum = 0;
    for (const { gained } of pushed) sum += gained[c];
    most = Math.max(most, sum);
  }
  return most;
}
