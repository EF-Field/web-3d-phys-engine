import type { ParamSchema } from '../params/schema';

// A simulation over the cells of a grid as the GPU steps it (webGPU/renderer/compute/fields):
// a set of float arrays, one value per cell each, and kernels its owner supplies. What the
// arrays mean is the owner's; the renderer keeps them, runs the kernels over them and hands
// them back when asked.

/**
 * The simulation's kernels, supplied by the simulation. Its fragments are composed after the
 * renderer's shaders/compute/fields/access.wgsl, whose `p` holds the cell count (`p.cells`) and
 * every param by its name, whose `F_<FIELD>` constants name the fields and whose
 * `field(F_X, i)` / `set_field(F_X, i, value)` read and write them. A kernel is an entry point
 * of workgroup size `FIELD_WORKGROUP`, one thread per cell (a thread past `p.cells` returns).
 *
 * All the fields are one buffer and a kernel's threads run together, so a kernel may write a
 * field only at its own cell, and may not read at another cell a field it writes.
 */
export interface FieldProgram {
  /** The shader module's id */
  readonly id: string;
  /** WGSL fragments by file name, composed in this order; the last holds the entry points */
  readonly fragments: ReadonlyMap<string, string>;
  /** The arrays, in the order of their `F_` constants (a name in camelCase is `F_CAMEL_CASE`) */
  readonly fields: readonly string[];
  /** The uniform the kernels read as `p`, after its `cells` */
  readonly params: ParamSchema;
  /**
   * Entry points that move the state between cells, run when a job asks for it (`rearrange`)
   * and before anything else of the frame, its writes too. To them alone `kept_field(F_X, i)`
   * reads the state as it stood, at any cell and of any field (`FIELD_COUNT` of them), so they
   * may write every field at their own cell.
   */
  readonly rearrange?: readonly string[];
  /** Entry points run once ahead of the frame's steps */
  readonly begin: readonly string[];
  /** The entry points of one step, dispatched in this order */
  readonly step: readonly string[];
}

export const FIELD_WORKGROUP = 64;

/**
 * Boxes of `size` cells of a grid of `grid` cells (x fastest), each named by its corner cell
 * (x, y, z) in `corners`, three numbers a box: any cell of the grid, the box may reach past
 * it. Their values for `fields` are packed field after field, box after box, cell after cell
 * (x fastest); a box's cells beyond the grid read as 0 and are not written.
 */
export interface FieldTiles {
  grid: readonly [number, number, number];
  size: readonly [number, number, number];
  corners: Int32Array;
  fields: readonly string[];
}

/** What a read-back brings: see `FieldJob.readback`. */
export interface FieldReadback {
  // The span of the program's fields asked for, from field `first` (`fieldOf`)
  state: Float32Array;
  first: number;
  // Each field of `sums`, summed over the cells
  sums: Float64Array;
  // The tiles' values, packed as `FieldTiles` says
  tiles: Float32Array;
}

export interface FieldJob {
  // The simulation's entity: its removal releases the GPU copy
  entityId: number;
  // Identity of the simulation's buffers among its entity's
  key: string;
  program: FieldProgram;
  cells: number;
  params: Readonly<Record<string, unknown>>;
  // Runs the program's `rearrange` kernels first, on the state as the frame before left it
  rearrange?: boolean;
  // Fields the GPU takes before this frame's work, each `cells` long: every field the kernels
  // read before they write it the first frame, then whatever the owner feeds it
  write?: ReadonlyMap<string, Float32Array>;
  // Values the GPU takes for the cells of some tiles, after `write`
  scatter?: FieldTiles & { values: Float32Array };
  // Steps to run this frame, after the `begin` kernels
  steps: number;
  // Asks for the state as it stands before this frame's writes and work, handed to `done` a
  // frame or more later: the span of the program's fields that holds `fields` (every field when
  // it is left out, none when it is empty), the sums of `sums` over every cell and the cells of
  // `tiles`. The fields of `clear` are zeroed behind the copy, so what a kernel sums into them
  // is read exactly once. One copy is on the way at a time: a request made meanwhile is
  // dropped, with its clearing
  readback?: {
    fields?: readonly string[];
    sums?: readonly string[];
    tiles?: FieldTiles;
    clear: readonly string[];
    done(copy: FieldReadback): void;
  };
}

/**
 * Matter suspended in the cells of a field simulation, drawn as a participating medium (a fog of
 * droplets the air holds): it dims what lies behind it and scatters the scene's light. The
 * renderer reads the field from the GPU state of the job of `entityId` / `key` as the frame's
 * steps leave it, so what is drawn is the simulation's own. The grid is a window on a medium that
 * goes on: beyond it, in the layer from its floor to its top, lies `around`, what the grid's
 * open faces take in.
 */
export interface FieldMedium {
  entityId: number;
  key: string;
  program: FieldProgram;
  // kg of the matter in each cell
  field: string;
  // m/s of the flow carrying it, at each cell's +x, +y, +z faces: its detail drifts with it
  flow?: readonly [string, string, string];
  // m²/kg; and the share of the extinction that scatters
  massExtinction: number;
  // kg/m³ of the matter beyond the grid
  around: number;
  albedo: number;
  // The grid: the low corner of its first cell, world units; a cell's edge, metres; cells by
  // axis (x fastest in the field); world units a metre
  origin: readonly [number, number, number];
  cellSize: number;
  size: readonly [number, number, number];
  unit: number;
}

/** A field's values in a read-back copy whose span begins at field `first`. */
export function fieldOf(
  program: FieldProgram,
  cells: number,
  state: Float32Array,
  name: string,
  first = 0,
): Float32Array {
  const index = program.fields.indexOf(name);
  if (index < 0) throw new Error(`field program ${program.id} has no field ${name}`);
  const at = index - first;
  if (at < 0 || (at + 1) * cells > state.length) {
    throw new Error(`field ${name} of ${program.id} is not in the copy`);
  }
  return state.subarray(at * cells, (at + 1) * cells);
}

/** The span of the program's fields that holds `names`: its first and how many. */
export function fieldSpan(program: FieldProgram, names: readonly string[]): [number, number] {
  let first = program.fields.length;
  let last = -1;
  for (const name of names) {
    const index = program.fields.indexOf(name);
    if (index < 0) throw new Error(`field program ${program.id} has no field ${name}`);
    first = Math.min(first, index);
    last = Math.max(last, index);
  }
  return last < 0 ? [0, 0] : [first, last - first + 1];
}
