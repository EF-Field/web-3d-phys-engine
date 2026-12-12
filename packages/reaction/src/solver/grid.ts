/**
 * A regular 2D grid of square cells, row by row: cell (x, y) is at `x + y * width`. Fields over
 * it are flat arrays of one number per cell. Its edge is closed: nothing crosses it.
 *
 * Every kernel over a grid is node-parallel: a cell (or a face) is written from the previous
 * state of itself and its four neighbours only, so the loop order is free.
 */
export interface Grid {
  readonly width: number;
  readonly height: number;
  // m, the side of a cell
  readonly cellSize: number;
}

export function createGrid(width: number, height: number, cellSize: number): Grid {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error(`grid: ${width} x ${height} is not a size`);
  }
  if (!(cellSize > 0)) throw new Error(`grid: cell size ${cellSize}`);
  return { width, height, cellSize };
}

export function cellCount(grid: Grid): number {
  return grid.width * grid.height;
}

export function cellIndex(grid: Grid, x: number, y: number): number {
  return x + y * grid.width;
}
