import { SpatialGrid } from './SpatialGrid';

/** How a population of things is laid into its grid. */
export interface PopulationSpec {
  /** Cell width, in the caller's world units. */
  cellSize: number;
  /** Columns instead of cells: y is ignored. */
  planar?: boolean;
  /** Puts every thing of the population into `grid`, between its `begin` and `end`. */
  fill: (grid: SpatialGrid) => void;
}

interface Population {
  readonly grid: SpatialGrid;
  readonly fill?: (grid: SpatialGrid) => void;
  // A coarser grid is filled from this one, `factor` of its cells to one
  readonly from?: Population;
  readonly factor: number;
  current: boolean;
}

/**
 * The grids of a step, shared by everything that searches it: each population (the plates in
 * the air, the solids, the clusters…) is laid into its grid once, the first time a pass asks for
 * it after its things have moved, and every later pass of the step reads the same one. A coarser
 * grid of a population is derived from its finer one without looking at a position again.
 *
 * Whoever moves a population's things says so (`moved`), or a new step marks all of them
 * (`step`): nothing is found out by comparing against what was there before.
 */
export class SpatialIndex {
  private readonly populations = new Map<string, Population>();

  /** Declares a population and how it is laid into its grid. */
  define(name: string, spec: PopulationSpec): void {
    this.add(name, {
      grid: new SpatialGrid(spec.cellSize, { planar: spec.planar }),
      fill: spec.fill,
      factor: 1,
      current: false,
    });
  }

  /** Declares a grid of `of`'s things `factor` (a whole number) of its cells wide. */
  derive(name: string, of: string, factor: number): void {
    if (!Number.isInteger(factor) || factor < 2) {
      throw new Error(`SpatialIndex.derive: factor ${factor} is not a whole number above 1`);
    }
    const from = this.get(of);
    this.add(name, {
      grid: new SpatialGrid(from.grid.cellSize * factor, { planar: from.grid.planar }),
      from,
      factor,
      current: false,
    });
  }

  /** Whether a population is declared. */
  has(name: string): boolean {
    return this.populations.has(name);
  }

  /** A population's grid for this step, laid out if its things moved since it last was. */
  grid(name: string): SpatialGrid {
    return this.current(this.get(name));
  }

  /** A population's things moved: its grid, and those derived from it, are laid out anew. */
  moved(name: string): void {
    const moved = this.get(name);
    for (const population of this.populations.values()) {
      for (let p: Population | undefined = population; p; p = p.from) {
        if (p === moved) {
          population.current = false;
          break;
        }
      }
    }
  }

  /** Forgets every population. */
  clear(): void {
    this.populations.clear();
  }

  /** Every population's things may have moved. */
  step(): void {
    for (const population of this.populations.values()) population.current = false;
  }

  /** Sets a population's cell width (world units), laying it out anew. */
  resize(name: string, cellSize: number): void {
    const population = this.get(name);
    if (population.from) throw new Error(`SpatialIndex.resize: '${name}' is derived`);
    population.grid.begin(cellSize);
    population.grid.end();
    this.moved(name);
  }

  private current(population: Population): SpatialGrid {
    const grid = population.grid;
    if (population.current) return grid;
    if (population.from) {
      grid.coarsen(this.current(population.from), population.factor);
    } else {
      grid.begin();
      population.fill!(grid);
      grid.end();
    }
    population.current = true;
    return grid;
  }

  private add(name: string, population: Population): void {
    if (this.populations.has(name)) {
      throw new Error(`SpatialIndex: population '${name}' is already declared`);
    }
    this.populations.set(name, population);
  }

  private get(name: string): Population {
    const population = this.populations.get(name);
    if (!population) throw new Error(`SpatialIndex: no population '${name}'`);
    return population;
  }
}
