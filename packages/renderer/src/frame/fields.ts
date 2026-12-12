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
  // Steps to run this frame, after the `begin` kernels
  steps: number;
  // Asks for every field as it stands before this frame's writes and work (`fieldOf` finds one
  // in the copy), handed to `done` a frame or more later; the fields of `clear` are zeroed
  // behind the copy, so what a kernel sums into them is read exactly once. One copy is on the
  // way at a time: a request made meanwhile is dropped, with its clearing
  readback?: { clear: readonly string[]; done(state: Float32Array): void };
}

/** A field's values in a read-back state. */
export function fieldOf(
  program: FieldProgram,
  cells: number,
  state: Float32Array,
  name: string,
): Float32Array {
  const index = program.fields.indexOf(name);
  if (index < 0) throw new Error(`field program ${program.id} has no field ${name}`);
  return state.subarray(index * cells, (index + 1) * cells);
}
