import { Physics } from '@physics';
import type { SpatialGrid } from '@ecs/core/spatial/SpatialGrid';
import { heatTo } from './body';
import { bodyCarrier } from './contact';
import type { Placed } from './geometry';
import { gapAccess, type Medium } from './medium';
import type { Rules } from './rules';

// m: the cells a crowd's radiation is passed on through, about as wide as a leaf is long: what a
// body sends out falls on those within about this far of it
const CROWD_CELL = 0.07;
// m: how far about it a body looks for what stands in its way: past that its radiation is out
const CROWD_REACH = 0.1;
// The cells about a body it is shared out over: those whose middles lie around it
const SHARES = 8;

/**
 * Many small bodies lying about each other (leaves in a heap), as they exchange radiation: not
 * one with another but through the cells of a grid. Each body sends what it radiates into the
 * cells about it, and takes from each what all the bodies there sent, so what it costs goes by
 * how many bodies there are, however close they lie.
 */
export interface Crowd {
  // The bodies of it, as indices into the placed bodies
  members: number[];
  // By member: the cells it is shared out over, SHARES each, and the share of its surface that
  // faces the others in each
  cells: Int32Array;
  facing: Float64Array;
  // By member: that share in all its cells together
  seen: Float64Array;
  // By member: m between it and what it faces
  apart: Float64Array;
  // How many cells there are
  count: number;
}

/** Where the bodies `members` lie among each other. `grid` is the caller's, to number the cells. */
export function findCrowd(placed: readonly Placed[], members: number[], grid: SpatialGrid): Crowd {
  const cells = new Int32Array(members.length * SHARES);
  const shares = new Float64Array(members.length * SHARES);
  const seen = new Float64Array(members.length);
  const apart = new Float64Array(members.length);
  grid.begin(CROWD_CELL);
  members.forEach((index, m) => {
    const { center } = placed[index].box;
    for (let corner = 0; corner < SHARES; corner++) {
      let share = 1;
      const at = [0, 0, 0];
      for (let k = 0; k < 3; k++) {
        // In cells from the middle of the first of the two it lies between along the axis
        const along = center[k] / CROWD_CELL - 0.5;
        const first = Math.floor(along);
        const second = (corner >> k) & 1;
        share *= second ? along - first : 1 - (along - first);
        at[k] = (first + second + 0.5) * CROWD_CELL;
      }
      cells[m * SHARES + corner] = grid.insert(m, at[0], at[1], at[2]);
      shares[m * SHARES + corner] = share;
    }
  });
  grid.end();
  const count = grid.cells;
  // m² of surface in each cell
  const surface = new Float64Array(count);
  members.forEach((index, m) => {
    const { area } = placed[index].body;
    for (let s = m * SHARES; s < (m + 1) * SHARES; s++) surface[cells[s]] += shares[s] * area;
  });
  const facing = new Float64Array(members.length * SHARES);
  members.forEach((index, m) => {
    const { area } = placed[index].body;
    // m² of the others' surface in a m³ about it
    let about = 0;
    for (let s = m * SHARES; s < (m + 1) * SHARES; s++) {
      const density = Math.max(0, surface[cells[s]] - shares[s] * area) / CROWD_CELL ** 3;
      about += shares[s] * density;
      // Surface lying every way stands in the way of a ray with a quarter of itself. Cell by
      // cell: a body at the edge of the crowd sees out on the side where there are few
      facing[s] = shares[s] * -Math.expm1((-density * CROWD_REACH) / 4);
      seen[m] += facing[s];
    }
    // Sheets stacked have two faces to each gap between them
    apart[m] = 2 / about;
  });
  return { members, cells, facing, seen, apart, count };
}

/**
 * Takes the crowd's part off what each body shows the world (`open`) and shows the air freely
 * (`access`), both shares of its surface by index into the placed bodies: what it faces in the
 * crowd radiates back at it, and between the two the air stands as in a gap that wide.
 */
export function coverInCrowd(
  crowd: Crowd,
  medium: Medium,
  conductivity: number,
  open: number[],
  access: number[],
): void {
  crowd.members.forEach((index, m) => {
    if (!(crowd.seen[m] > 0)) return;
    // Of a box with less outside than its body has surface, the rest faces the body itself
    const outside = Math.max(0, open[index]);
    crowd.seen[m] *= outside;
    for (let s = m * SHARES; s < (m + 1) * SHARES; s++) crowd.facing[s] *= outside;
    open[index] -= crowd.seen[m];
    access[index] -= crowd.seen[m] * (1 - gapAccess(medium, conductivity, crowd.apart[m]));
  });
}

/** W/K a member's surface exchanges with the others about it. */
export function crowdExchange({ body }: Placed, seen: number): number {
  return (
    4 * body.emissivity * Physics.const.STEFAN_BOLTZMANN * body.area * seen * body.temperature ** 3
  );
}

/**
 * What the crowd's bodies radiate at each other in `dt` seconds. One pass into the cells and one
 * out of them: a cell passes on what it is sent, each body taking of it as much as it sends in
 * itself, so that the crowd as a whole gains and loses nothing.
 */
export function radiateInCrowd(
  rules: Rules,
  crowd: Crowd,
  placed: readonly Placed[],
  dt: number,
): void {
  const { members, cells, facing, seen } = crowd;
  let hottest = 0;
  let coldest = Infinity;
  for (const index of members) {
    const { body } = placed[index];
    if (!(body.mass > 0)) continue;
    hottest = Math.max(hottest, body.temperature);
    coldest = Math.min(coldest, body.temperature);
  }
  // By member: W/K⁴ it exchanges per share of its surface, and its K⁴
  const exchange = new Float64Array(members.length);
  const level = new Float64Array(members.length);
  // By cell: the bodies' exchange through it, and that times their level
  const through = new Float64Array(crowd.count);
  const sent = new Float64Array(crowd.count);
  members.forEach((index, m) => {
    const { body } = placed[index];
    if (!(body.mass > 0)) return;
    const T = body.temperature;
    level[m] = T ** 4;
    const free = body.emissivity * Physics.const.STEFAN_BOLTZMANN * body.area;
    if (!(free * seen[m] > 0)) return;
    // Over the step a body comes toward what is about it and no further: a scrap of one takes
    // less than its surface would at first. No surroundings are hotter than the hottest
    const perKelvin = (T * T + hottest * hottest) * (T + hottest);
    // J/K on the way to either, a transition's heat spread over it
    const capacity = Math.min(
      hottest > T ? heatTo(body, hottest) / (hottest - T) : Infinity,
      coldest < T ? heatTo(body, coldest) / (coldest - T) : Infinity,
    );
    const pace = (free * seen[m] * perKelvin * dt) / capacity;
    exchange[m] = pace > 1e-9 ? (free * -Math.expm1(-pace)) / pace : free;
    for (let s = m * SHARES; s < (m + 1) * SHARES; s++) {
      const part = facing[s] * exchange[m];
      through[cells[s]] += part;
      sent[cells[s]] += part * level[m];
    }
  });
  members.forEach((index, m) => {
    if (!(exchange[m] > 0)) return;
    let heat = 0;
    for (let s = m * SHARES; s < (m + 1) * SHARES; s++) {
      if (facing[s] > 0) heat += facing[s] * (sent[cells[s]] / through[cells[s]] - level[m]);
    }
    heat *= exchange[m] * dt;
    if (heat === 0) return;
    const carrier = bodyCarrier(rules, placed[index].body);
    carrier.give('heat', heat, 'radiation', dt);
    carrier.settle();
  });
}
