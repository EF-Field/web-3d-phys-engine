import type { KeptGrid } from './KeptGrid';
import { type Scope, type ScopedGrid, Selection } from './Scope';
import { SpatialGrid } from './SpatialGrid';

/** How a population of things is laid into its grid. */
export interface PopulationSpec {
  /** Cell width, in the caller's world units; a function where each laying out finds its own. */
  cellSize: number | (() => number);
  /** Columns instead of cells: y is ignored. */
  planar?: boolean;
  /** Puts every thing of the population into `grid`, between its `begin` and `end`. */
  fill: (grid: SpatialGrid) => void;
  /**
   * Lays the population out once in so many steps (1: every step), where finding out where its
   * things are costs more than looking a little further for them. The grid then shows where they
   * were up to that many steps ago, and `select` looks `drift` further, so that it misses none.
   */
  every?: number;
  /** World units: at least how far any of the things has moved since the last `fill`. */
  drift?: () => number;
}

interface Population {
  readonly grid: SpatialGrid;
  // Finds the cell width of a laying out, where it is not the same for all
  readonly width?: () => number;
  readonly every: number;
  readonly drift?: () => number;
  // Steps begun since it was laid out
  age: number;
  readonly fill?: (grid: SpatialGrid) => void;
  // A coarser grid is filled from this one, `factor` of its cells to one
  readonly from?: Population;
  readonly factor: number;
  current: boolean;
}

interface Kept {
  readonly grid: KeptGrid;
  readonly takeIn?: () => void;
}

// What a grid held in a scope, as of these versions of the two
interface Selected {
  readonly selection: Selection;
  grid: number;
  scope: number;
  slack: number;
}

/**
 * The grids of a step, shared by everything that searches it: each population (the plates in
 * the air, the solids, the clusters…) is laid into its grid once, the first time a pass asks for
 * it after its things have moved, and every later pass of the step reads the same one. A coarser
 * grid of a population is derived from its finer one without looking at a position again.
 *
 * Whoever moves a population's things says so (`moved`), or a new step marks all of them
 * (`step`): nothing is found out by comparing against what was there before.
 *
 * A population that mostly stays where it is comes with a grid its owner keeps (`keep`): nothing
 * lays it out, its owner puts each thing where it goes.
 *
 * A pass goes through what lies in its scope (`select`, `selectCells`), the same way for either.
 */
export class SpatialIndex {
  private readonly populations = new Map<string, Population>();
  private readonly kept = new Map<string, Kept>();
  // What was last selected, by grid and scope: cells and things apart
  private readonly cells = new Map<ScopedGrid, Map<Scope, Selected>>();
  private readonly things = new Map<ScopedGrid, Map<Scope, Selected>>();

  /** Declares a population and how it is laid into its grid. */
  define(name: string, spec: PopulationSpec): void {
    if ((spec.every ?? 1) > 1 && !spec.drift) {
      throw new Error(`SpatialIndex.define: '${name}' is laid out late without saying its drift`);
    }
    const { cellSize } = spec;
    const varies = typeof cellSize === 'function';
    this.add(name, {
      grid: new SpatialGrid(varies ? 1 : cellSize, { planar: spec.planar }),
      width: varies ? cellSize : undefined,
      fill: spec.fill,
      factor: 1,
      every: spec.every ?? 1,
      drift: spec.drift,
      age: 0,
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
      every: 1,
      age: 0,
      current: false,
    });
  }

  /**
   * Declares a population whose grid its owner keeps. `takeIn` brings the grid up to date before
   * it is searched, where its owner only notes what moved until something is looked for.
   */
  keep(name: string, grid: KeptGrid, takeIn?: () => void): void {
    if (this.has(name)) throw new Error(`SpatialIndex: population '${name}' is already declared`);
    this.kept.set(name, { grid, takeIn });
  }

  /** Forgets a population whose things are gone, and what was selected of it. */
  drop(name: string): void {
    const grid = this.kept.get(name)?.grid ?? this.populations.get(name)?.grid;
    if (!grid) return;
    this.kept.delete(name);
    this.populations.delete(name);
    this.cells.delete(grid);
    this.things.delete(grid);
  }

  /** Whether a population is declared. */
  has(name: string): boolean {
    return this.populations.has(name) || this.kept.has(name);
  }

  /**
   * The things of a population in a scope, each once: all that lie in it, and some a little
   * outside. The selection is the index's own: it holds until the same is asked for again after
   * the population or the scope changed. One is kept for every scope asked with, so a pass keeps
   * its scope and refills it rather than making a new one each time.
   */
  select(name: string, scope: Scope): Selection {
    return this.selected(name, scope, this.things, (grid, into, slack) =>
      grid.selectThings(scope, into, slack),
    );
  }

  /** The cells of a population's grid that hold anything in a scope, each once (see `select`). */
  selectCells(name: string, scope: Scope): Selection {
    return this.selected(name, scope, this.cells, (grid, into, slack) =>
      grid.selectCells(scope, into, slack),
    );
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
    this.kept.clear();
    this.cells.clear();
    this.things.clear();
  }

  /** A new step: every population's things may have moved. */
  step(): void {
    for (const population of this.populations.values()) {
      if (population.from) continue;
      if (++population.age >= population.every) population.current = false;
    }
    // A coarser grid is as old as the one it comes from
    for (const population of this.populations.values()) {
      if (!sourceOf(population).current) population.current = false;
    }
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
      grid.begin(population.width?.());
      population.fill!(grid);
      grid.end();
    }
    population.current = true;
    population.age = 0;
    return grid;
  }

  private selected(
    name: string,
    scope: Scope,
    last: Map<ScopedGrid, Map<Scope, Selected>>,
    select: (grid: ScopedGrid, into: Selection, slack: number) => void,
  ): Selection {
    const kept = this.kept.get(name);
    kept?.takeIn?.();
    let grid: ScopedGrid | undefined = kept?.grid;
    let slack = 0;
    if (!grid) {
      const population = this.get(name);
      grid = this.current(population);
      const source = sourceOf(population);
      if (source.age > 0) slack = source.drift!();
    }
    let scopes = last.get(grid);
    if (!scopes) last.set(grid, (scopes = new Map()));
    let found = scopes.get(scope);
    if (!found) {
      found = { selection: new Selection(), grid: -1, scope: -1, slack: 0 };
      scopes.set(scope, found);
    }
    if (found.grid !== grid.version || found.scope !== scope.version || found.slack !== slack) {
      select(grid, found.selection, slack);
      found.grid = grid.version;
      found.scope = scope.version;
      found.slack = slack;
    }
    return found.selection;
  }

  private add(name: string, population: Population): void {
    if (this.has(name)) {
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

// The population a grid's things are laid out for: its own, or what it is derived from
function sourceOf(population: Population): Population {
  let source = population;
  while (source.from) source = source.from;
  return source;
}
