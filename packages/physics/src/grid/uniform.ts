import type { Vec3 } from '../vec';
import { overlap } from '../volume/box';
import { bounds, contains, measure, type Shape, thinnest } from '../volume/shape';

/** A grid of nx·ny·nz cubic cells of `cellSize` from `origin`, cell (x, y, z) at x + nx·(y + ny·z). */
export interface UniformGrid {
  origin: ArrayLike<number>;
  cellSize: number;
  nx: number;
  ny: number;
  nz: number;
}

/** What of a shape the grid holds: the volume in its cells, and the volume beyond them. */
export interface Coverage {
  inside: number;
  outside: number;
}

// Points per axis a cell is sampled at: enough for the shape's thinnest extent to be met by two
// layers of points, never fewer than 2 nor more than 8
function samplesFor(shape: Shape, cellSize: number): number {
  return Math.min(8, Math.max(2, Math.ceil((2 * cellSize) / Math.max(thinnest(shape), 1e-9))));
}

/**
 * Every cell the shape reaches, with the volume of the shape in it and the cell's center
 * (`visit`'s `center` is reused between calls). A box is measured exactly; any other shape is
 * sampled at points through each cell, finer for a shape thinner than the cells. What lies beyond
 * the grid is the shape's volume less what its cells hold, so a shape is never given out as more
 * than all of it.
 */
export function covered(
  grid: UniformGrid,
  shape: Shape,
  visit: (cell: number, volume: number, center: Vec3) => void,
): Coverage {
  const { origin, cellSize: h, nx, ny, nz } = grid;
  const [low, high] = bounds(shape);
  const range = (k: number, n: number): [number, number] => [
    Math.max(0, Math.floor((low[k] - origin[k]) / h)),
    Math.min(n - 1, Math.floor((high[k] - origin[k]) / h)),
  ];
  const [x0, x1] = range(0, nx);
  const [y0, y1] = range(1, ny);
  const [z0, z1] = range(2, nz);
  const samples = shape.kind === 'box' ? 0 : samplesFor(shape, h);
  const sampleVolume = samples > 0 ? (h / samples) ** 3 : 0;
  const center: Vec3 = [0, 0, 0];
  const cellLow: Vec3 = [0, 0, 0];
  const cellHigh: Vec3 = [0, 0, 0];
  const point: Vec3 = [0, 0, 0];
  let inside = 0;
  for (let z = z0; z <= z1; z++) {
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        cellLow[0] = origin[0] + x * h;
        cellLow[1] = origin[1] + y * h;
        cellLow[2] = origin[2] + z * h;
        let volume = 0;
        if (shape.kind === 'box') {
          cellHigh[0] = cellLow[0] + h;
          cellHigh[1] = cellLow[1] + h;
          cellHigh[2] = cellLow[2] + h;
          volume = overlap(shape, cellLow, cellHigh);
        } else {
          let hits = 0;
          for (let k = 0; k < samples; k++) {
            point[2] = cellLow[2] + ((k + 0.5) / samples) * h;
            for (let j = 0; j < samples; j++) {
              point[1] = cellLow[1] + ((j + 0.5) / samples) * h;
              for (let i = 0; i < samples; i++) {
                point[0] = cellLow[0] + ((i + 0.5) / samples) * h;
                if (contains(shape, point)) hits++;
              }
            }
          }
          volume = hits * sampleVolume;
        }
        if (!(volume > 0)) continue;
        inside += volume;
        center[0] = cellLow[0] + h / 2;
        center[1] = cellLow[1] + h / 2;
        center[2] = cellLow[2] + h / 2;
        visit(x + nx * (y + ny * z), volume, center);
      }
    }
  }
  return { inside, outside: Math.max(0, measure(shape) - inside) };
}
