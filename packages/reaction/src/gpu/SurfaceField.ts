import { fieldOf, type FieldJob } from '@renderer/frame/fields';
import type { Medium } from '../core/medium';
import type { Rules } from '../core/rules';
import { evenStep } from '../solver/pipes';
import { SURFACE_SAFETY, surfaceStableStep } from '../surface/step';
import { settleSurface, type Surface } from '../surface/surface';
import {
  SURFACE_DEPOSITS,
  SURFACE_FIELDS,
  SURFACE_PROGRAM,
  SURFACE_TOTALS,
  type SurfaceFieldName,
  surfaceParams,
  surfaceReference,
} from './surfaceProgram';

// Sub-steps a frame asks of the GPU at most; time owed past them waits for the next frame
const MAX_STEPS = 2048;

/** The three conserved fields of a surface, as the CPU counts them. */
interface Conserved {
  mass: Float64Array;
  enthalpy: Float64Array;
  groundHeat: Float64Array;
}

function conserved(surface: Surface): Conserved {
  return { mass: surface.mass, enthalpy: surface.enthalpy, groundHeat: surface.groundHeat };
}

const PARTS = ['mass', 'enthalpy', 'groundHeat'] as const;

/**
 * A surface whose step the GPU takes (`SURFACE_PROGRAM`). The GPU's state is the surface; the
 * `Surface` here is its mirror, some frames old, which the bodies, the current and the picture
 * read and write as they would the surface itself.
 *
 * What they write goes to the GPU as what it is: a change. Each frame the mirror's conserved
 * fields are compared with what the GPU was last told, and the difference is deposited, with
 * the state the mirror's layer went from and came to (the `deposit` kernel follows the change
 * as far as its own layer can). A copy read back was taken before the deposits of the frames
 * since, so those are put on top of it again before it replaces the mirror: a body never finds
 * back the water it already took.
 */
export class SurfaceField {
  // s of the surface's time the GPU has not been asked for
  owed = 0;

  private readonly reference: { enthalpy: number; temperature: number };
  // The conserved fields as the GPU holds them, by what it was sent; unset before the upload
  private sent?: Conserved;
  // Deposits a copy on its way back may not hold yet, by the frame that sent them
  private pending: { frame: number; change: Conserved }[] = [];
  private frames = 0;
  // The last frame that gave the GPU work, and the newest copy's: a copy older than the work
  // is not the surface as it stands
  private worked = 0;
  private seen = 0;
  // Uploads so far: a copy of an earlier upload's state is of no use
  private epoch = 0;

  constructor(
    private readonly rules: Rules,
    readonly surface: Surface,
  ) {
    this.reference = surfaceReference(surface);
  }

  /** The mirror was stepped on its own: the GPU's state is void and is sent anew. */
  release(): void {
    this.sent = undefined;
    this.pending = [];
    this.owed = 0;
    this.epoch++;
  }

  /** The frame's job: the mirror's changes and the time owed, under `medium`. */
  frame(entityId: number, medium: Medium): FieldJob | undefined {
    const { surface, rules } = this;
    const cells = surface.mass.length;
    const frame = ++this.frames;
    const write = new Map<SurfaceFieldName, Float32Array>();

    const upload = !this.sent;
    if (!this.sent) {
      for (const name of SURFACE_FIELDS) write.set(name, new Float32Array(cells));
      this.pack(conserved(surface), write, 'mass', 'heat', 'ground');
      write.get('terrain')!.set(surface.terrain);
      write.get('east')!.set(surface.flow.east);
      write.get('north')!.set(surface.flow.north);
      this.sent = {
        mass: surface.mass.slice(),
        enthalpy: surface.enthalpy.slice(),
        groundHeat: surface.groundHeat.slice(),
      };
    } else {
      const change = this.changeSince(this.sent);
      if (change) {
        for (const name of SURFACE_DEPOSITS) write.set(name, new Float32Array(cells));
        this.pack(change, write, 'addMass', 'addHeat', 'addGround', false);
        this.specific(this.sent, write.get('from')!);
        this.specific(surface, write.get('toward')!);
        this.pending.push({ frame, change });
        for (const part of PARTS) this.sent[part].set(surface[part]);
      }
    }

    let steps = 0;
    let dt = 0;
    if (this.owed > 0) {
      dt = evenStep(this.owed, SURFACE_SAFETY * surfaceStableStep(rules, surface, medium));
      steps = dt > 0 ? Math.min(MAX_STEPS, Math.round(this.owed / dt)) : 0;
      this.owed = Math.max(0, this.owed - steps * dt);
    }
    if (steps > 0 || write.size > 0) this.worked = frame;
    else if (this.seen > this.worked) return undefined;

    const { epoch } = this;
    return {
      entityId,
      key: 'surface',
      program: SURFACE_PROGRAM,
      cells,
      params: surfaceParams(rules, surface, medium, dt),
      write,
      steps,
      readback: upload
        ? undefined
        : {
            clear: SURFACE_TOTALS,
            done: ({ state }) => {
              if (epoch === this.epoch) this.receive(state, frame);
            },
          },
    };
  }

  // The mirror's conserved fields less `base`; undefined when nothing changed
  private changeSince(base: Conserved): Conserved | undefined {
    const { surface } = this;
    const cells = surface.mass.length;
    const change: Conserved = {
      mass: new Float64Array(cells),
      enthalpy: new Float64Array(cells),
      groundHeat: new Float64Array(cells),
    };
    let any = false;
    for (const part of PARTS) {
      for (let i = 0; i < cells; i++) {
        change[part][i] = surface[part][i] - base[part][i];
        any ||= change[part][i] !== 0;
      }
    }
    return any ? change : undefined;
  }

  // Conserved values into the kernels' fields: enthalpy and ground heat from the reference
  // (`absolute`), or as changes, which only the mass that came with them shifts
  private pack(
    from: Conserved,
    write: Map<SurfaceFieldName, Float32Array>,
    mass: SurfaceFieldName,
    heat: SurfaceFieldName,
    ground: SurfaceFieldName,
    absolute = true,
  ): void {
    const { reference, surface } = this;
    const offset = absolute ? surface.ground.capacity * reference.temperature : 0;
    const masses = write.get(mass)!;
    const heats = write.get(heat)!;
    const grounds = write.get(ground)!;
    for (let i = 0; i < masses.length; i++) {
      masses[i] = from.mass[i];
      heats[i] = from.enthalpy[i] - from.mass[i] * reference.enthalpy;
      grounds[i] = from.groundHeat[i] - offset;
    }
  }

  // J/kg of the layer on each cell, from the kernels' reference; 0 where there is none
  private specific(of: Pick<Conserved, 'mass' | 'enthalpy'>, into: Float32Array): void {
    for (let i = 0; i < into.length; i++) {
      into[i] = of.mass[i] > 0 ? of.enthalpy[i] / of.mass[i] - this.reference.enthalpy : 0;
    }
  }

  // A copy of the GPU's state, taken ahead of frame `frame`'s deposits and steps
  private receive(state: Float32Array, frame: number): void {
    const { surface, reference, sent } = this;
    if (!sent || frame <= this.seen) return;
    this.seen = frame;
    const cells = surface.mass.length;
    const read = (name: SurfaceFieldName) => fieldOf(SURFACE_PROGRAM, cells, state, name);
    const unsent = this.changeSince(sent);

    const mass = read('mass');
    const heat = read('heat');
    const ground = read('ground');
    const offset = surface.ground.capacity * reference.temperature;
    for (let i = 0; i < cells; i++) {
      sent.mass[i] = mass[i];
      sent.enthalpy[i] = heat[i] + mass[i] * reference.enthalpy;
      sent.groundHeat[i] = ground[i] + offset;
    }
    this.pending = this.pending.filter((deposit) => deposit.frame >= frame);
    for (const { change } of this.pending) {
      for (const part of PARTS) {
        for (let i = 0; i < cells; i++) sent[part][i] += change[part][i];
      }
    }
    for (const part of PARTS) {
      surface[part].set(sent[part]);
      if (unsent) for (let i = 0; i < cells; i++) surface[part][i] += unsent[part][i];
    }

    const total = (name: SurfaceFieldName): number => {
      const values = read(name);
      let sum = 0;
      for (let i = 0; i < cells; i++) sum += values[i];
      return sum;
    };
    const { ledger, exchange } = surface;
    const convected = total('convected');
    ledger.convection += convected;
    exchange.heat -= convected;
    ledger.radiation += total('radiated');
    ledger.ground += total('groundTaken');
    const vapor = total('vapor');
    const vaporEnthalpy = total('vaporHeat') + vapor * reference.enthalpy;
    ledger.phaseExchange -= vaporEnthalpy;
    ledger.massOut += vapor;
    exchange.vapor += vapor;
    exchange.vaporEnthalpy += vaporEnthalpy;
    const intake = total('intake');
    const intakeEnthalpy = total('intakeHeat') + intake * reference.enthalpy;
    ledger.phaseExchange += intakeEnthalpy;
    ledger.massIn += intake;
    exchange.intake += intake;
    exchange.intakeEnthalpy += intakeEnthalpy;
    // What a deposit took from a cell that no longer held it was made up by the kernel, as
    // liquid at the reference
    const short = total('short');
    ledger.massIn += short;
    ledger.inflow += short * reference.enthalpy;

    settleSurface(this.rules, surface);
  }
}
