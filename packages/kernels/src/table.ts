import type { Block, KernelModule } from './module';

/** A table's columns by name: how many planes each has (3 for a vector, 1 for a number). */
export type TableSchema = Readonly<Record<string, number>>;

/**
 * Rows of numbers the kernels work on, in the module's memory: each column is one or more
 * planes of one `f32` a row, plane after plane, so a kernel reads neighbouring rows of a plane
 * as one vector. Its owner packs what it has into the planes, runs kernels over the rows and
 * reads their planes back; what a row means is the owner's.
 *
 * It holds `capacity` rows, whole quads of them, of which the first `count` are in use. The
 * kernels cover whole quads (`rows`), so the rows past `count` in the last quad are worked on
 * too: they stay zero unless the owner writes them, and a kernel gives numbers for them that
 * nobody reads.
 */
export class Table<S extends TableSchema> {
  readonly capacity: number;
  count = 0;
  private readonly block: Block;
  private readonly offsets = new Map<keyof S, number>();

  constructor(
    private readonly module: KernelModule,
    readonly schema: S,
    rows: number,
  ) {
    this.capacity = module.quads(Math.max(rows, 1));
    let planes = 0;
    for (const column in schema) {
      this.offsets.set(column, planes);
      planes += schema[column];
    }
    this.block = module.take(planes * this.capacity * 4);
  }

  /** The rows a kernel covers to work on every row in use. */
  get rows(): number {
    return this.module.quads(this.count);
  }

  /** Plane `k` of `column`, every row of the table: a view to use now and not to keep. */
  plane(column: keyof S, k = 0): Float32Array {
    return this.block.f32(this.offsetOf(column, k), this.capacity);
  }

  /** Where plane `k` of `column` lies in the module's memory, for a kernel's params. */
  address(column: keyof S, k = 0): number {
    return this.block.address + this.offsetOf(column, k);
  }

  /** The addresses of every plane of `column`. */
  addresses(column: keyof S): number[] {
    return Array.from({ length: this.schema[column] }, (_, k) => this.address(column, k));
  }

  release(): void {
    this.block.release();
  }

  private offsetOf(column: keyof S, k: number): number {
    const first = this.offsets.get(column);
    if (first === undefined || k < 0 || k >= this.schema[column]) {
      throw new Error(`kernels: the table has no plane ${k} of ${String(column)}`);
    }
    return (first + k) * this.capacity * 4;
  }
}
