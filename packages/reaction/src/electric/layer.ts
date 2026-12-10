import type { Body } from '../core/body';
import type { Substance } from '../core/substance';
import { VACUUM_PERMITTIVITY, type ElectricContent } from './conductors';
import type { ElectricEdge } from './network';

/**
 * What the network needs of a layer of liquid lying on a grid of square cells (the ground
 * surface's water): the cells' size and, per cell, how much of the layer is liquid and how much
 * frozen. Cell (x, y) is at `x + y * width`.
 */
export interface ConductingLayer {
  readonly grid: { readonly width: number; readonly height: number; readonly cellSize: number };
  readonly substance: Pick<Substance, 'id' | 'def'>;
  // kg per cell
  readonly liquid: Float64Array;
  readonly solid: Float64Array;
}

/** The cells a body stands on and how its contact area divides among them. */
export interface LayerFootprint {
  cells: Int32Array;
  // They sum to 1
  shares: Float64Array;
  // m²
  area: number;
}

/**
 * S per square of a cell's layer: each phase's conductivity times the depth it would have spread
 * over the whole cell. A thin layer lies in patches, and patches conduct less than a sheet of
 * the same water; the even spread is the upper bound.
 */
export function sheetConductance(
  content: ElectricContent,
  layer: ConductingLayer,
  cell: number,
): number {
  const table = content.conductivity[layer.substance.id];
  if (!table) return 0;
  const { density } = layer.substance.def.mechanics;
  const area = layer.grid.cellSize ** 2;
  let sheet = 0;
  if (layer.liquid[cell] > 0 && table.liquid) {
    sheet += (table.liquid * layer.liquid[cell]) / density.liquid! / area;
  }
  if (layer.solid[cell] > 0 && table.solid) {
    sheet += (table.solid * layer.solid[cell]) / density.solid! / area;
  }
  return sheet;
}

/**
 * F of one cell's layer against the earth beneath it: a plate of the cell's area over the
 * ground slab's depth, through ground of `relativePermittivity` (moist soil 10–30, dry 3–5).
 */
export function cellCapacitance(
  layer: ConductingLayer,
  groundDepth: number,
  relativePermittivity: number,
): number {
  return (relativePermittivity * VACUUM_PERMITTIVITY * layer.grid.cellSize ** 2) / groundDepth;
}

/**
 * The layer's conductors: between neighbouring cells (each cell's half in series: two squares of
 * sheet), and, where `earth` is given, from each cell down through the ground slab to the earth
 * node. Node of cell i is `offset + i`. A dry or frozen cell conducts as little as its layer.
 */
export function layerEdges(
  content: ElectricContent,
  layer: ConductingLayer,
  offset: number,
  earth?: { node: number; substance: string; depth: number },
): ElectricEdge[] {
  const { width, height, cellSize } = layer.grid;
  const count = width * height;
  const sheet = new Float64Array(count);
  for (let i = 0; i < count; i++) sheet[i] = sheetConductance(content, layer, i);
  const edges: ElectricEdge[] = [];
  const join = (i: number, j: number) => {
    if (!(sheet[i] > 0) || !(sheet[j] > 0)) return;
    const resistance = 0.5 / sheet[i] + 0.5 / sheet[j];
    edges.push({
      a: offset + i,
      b: offset + j,
      conductance: 1 / resistance,
      shareA: 0.5 / sheet[i] / resistance,
    });
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = x + y * width;
      if (x + 1 < width) join(i, i + 1);
      if (y + 1 < height) join(i, i + width);
    }
  }
  if (earth) {
    const soil = content.conductivity[earth.substance]?.solid ?? 0;
    const down = (soil * cellSize * cellSize) / earth.depth;
    if (down > 0) {
      for (let i = 0; i < count; i++) {
        if (!(sheet[i] > 0)) continue;
        // The current crosses the slab and the layer's own depth is nothing beside it: the heat
        // lands in the ground, which the earth node stands for
        edges.push({ a: offset + i, b: earth.node, conductance: down, shareA: 0 });
      }
    }
  }
  return edges;
}

/**
 * A body standing in the layer: from its bulk to its contact face, then across the interface
 * into each cell under it, by share of the contact area. A cell with no layer under the body
 * takes nothing.
 */
export function standingEdges(
  content: ElectricContent,
  body: Body,
  conductivity: number,
  node: number,
  layer: ConductingLayer,
  offset: number,
  footprint: LayerFootprint,
): ElectricEdge[] {
  const edges: ElectricEdge[] = [];
  if (!(conductivity > 0) || !(body.area > 0)) return edges;
  for (let k = 0; k < footprint.cells.length; k++) {
    const cell = footprint.cells[k];
    const area = footprint.area * footprint.shares[k];
    if (!(area > 0) || !(sheetConductance(content, layer, cell) > 0)) continue;
    const bulk = body.volume / body.area / conductivity / area;
    const face = 1 / (content.contactConductance * area);
    const resistance = bulk + face;
    edges.push({
      a: node,
      b: offset + cell,
      conductance: 1 / resistance,
      shareA: (bulk + face / 2) / resistance,
    });
  }
  return edges;
}
