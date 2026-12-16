import type { SpatialGrid } from '@ecs/core/spatial/SpatialGrid';
import { heatCrossing } from './body';
import { type FireHeat, giveFlameHeat } from './contact';
import type { Fire } from './fire';
import {
  distanceToSegment,
  flameAxis,
  flameExposure,
  type Placed,
  type PlacedExposure,
  type Vec3,
  washOnce,
} from './geometry';
import type { Rules } from './rules';

// m: the cells a fire's radiation is worked out for. Past NEAR it changes little across one
const LIGHT_CELL = 0.15;
// m outside a fire's column within which what it does to a body is worked out for the body
// itself: there its gases may wash it, and its radiation changes within a cell
const NEAR = 0.3;
// The cells about a body it is lit in: those whose middles lie around it
const SHARES = 8;
// Points of a fire's axis its radiation is taken to leave from, seen from past NEAR
const AXIS_SAMPLES = 4;

/**
 * What the fires send far over many small bodies (leaves on the ground): not from each fire to
 * each body but through the cells of a grid the bodies lie in. A cell holds for each fire how
 * much of its radiation crosses there, and a body takes it by the faces it shows, so what it
 * costs goes by the bodies plus the fires times the cells, however many bodies lie in one. What
 * is close by a fire is met by it body by body (`near`).
 */
export interface FireLight {
  // The bodies lit, as indices into the placed bodies
  members: readonly number[];
  // By member: the cells it is lit in, SHARES each, the share of it in each, and the m² it shows
  // along each axis
  cells: Int32Array;
  shares: Float64Array;
  faces: Float64Array;
  // By fire and cell: 1/m² of its radiation crossing there along each axis, whichever way
  light: Float32Array;
  // How many cells there are
  count: number;
  near: PlacedExposure[];
}

/**
 * How the bodies `members` stand to the fires, of their surface the share `open` by index into
 * the placed bodies. `grid` is the caller's, to number the cells.
 */
export function findFireLight(
  placed: readonly Placed[],
  members: readonly number[],
  fires: readonly Fire[],
  wind: Vec3,
  open: readonly number[],
  grid: SpatialGrid,
): FireLight {
  const cells = new Int32Array(members.length * SHARES);
  const shares = new Float64Array(members.length * SHARES);
  const faces = new Float64Array(members.length * 3);
  // The middles of the cells
  const middles: number[] = [];
  grid.begin(LIGHT_CELL);
  members.forEach((index, m) => {
    const { center, size } = placed[index].box;
    for (let corner = 0; corner < SHARES; corner++) {
      let share = 1;
      const at = [0, 0, 0];
      for (let k = 0; k < 3; k++) {
        // In cells from the middle of the first of the two it lies between along the axis
        const along = center[k] / LIGHT_CELL - 0.5;
        const first = Math.floor(along);
        const second = (corner >> k) & 1;
        share *= second ? along - first : 1 - (along - first);
        at[k] = (first + second + 0.5) * LIGHT_CELL;
      }
      const cell = grid.insert(m, at[0], at[1], at[2]);
      for (let k = 0; k < 3; k++) middles[cell * 3 + k] = at[k];
      cells[m * SHARES + corner] = cell;
      shares[m * SHARES + corner] = share;
    }
    const shown = Math.max(0, open[index]);
    faces[m * 3] = shown * size[1] * size[2];
    faces[m * 3 + 1] = shown * size[0] * size[2];
    faces[m * 3 + 2] = shown * size[0] * size[1];
  });
  grid.end();
  const count = grid.cells;
  const { items, offsets } = grid;

  const light = new Float32Array(fires.length * count * 3);
  const near: PlacedExposure[] = [];
  // By member: the share of it in the cells close by the fire at hand
  const close = new Float64Array(members.length);
  const met: number[] = [];
  const p: Vec3 = [0, 0, 0];
  fires.forEach((fire, source) => {
    const { flame, box } = fire;
    const { base, tip } = flameAxis(flame, box, wind);
    const radius = Math.sqrt((box.size[0] * box.size[2]) / Math.PI);
    const alone = fire.members.length === 1 ? fire.members[0] : -1;
    for (let cell = 0; cell < count; cell++) {
      for (let k = 0; k < 3; k++) p[k] = middles[cell * 3 + k];
      if (distanceToSegment(p, base, tip) < radius + NEAR) {
        for (let e = offsets[cell]; e < offsets[cell + 1]; e++) {
          const m = items[e];
          if (close[m] === 0) met.push(m);
          close[m] += shareIn(cells, shares, m, cell);
        }
        continue;
      }
      const at = (source * count + cell) * 3;
      for (let i = 0; i < AXIS_SAMPLES; i++) {
        const t = (i + 0.5) / AXIS_SAMPLES;
        const x = p[0] - (base[0] + (tip[0] - base[0]) * t);
        const y = p[1] - (base[1] + (tip[1] - base[1]) * t);
        const z = p[2] - (base[2] + (tip[2] - base[2]) * t);
        const squared = x * x + y * y + z * z;
        const each = 1 / (4 * Math.PI * AXIS_SAMPLES * squared * Math.sqrt(squared));
        light[at] += Math.abs(x) * each;
        light[at + 1] += Math.abs(y) * each;
        light[at + 2] += Math.abs(z) * each;
      }
    }
    for (const m of met) {
      const share = close[m];
      close[m] = 0;
      const target = members[m];
      // A flame feeds the body it alone burns on where it burns
      if (!(share > 0) || target === alone || !(placed[target].body.mass > 0)) continue;
      const exposure = flameExposure(flame, box, placed[target].box, wind);
      near.push({
        source,
        target,
        immersed: exposure.immersed,
        view: exposure.view * Math.min(1, share),
      });
    }
    met.length = 0;
  });
  washOnce(near, placed.length);
  return { members, cells, shares, faces, light, count, near };
}

function shareIn(cells: Int32Array, shares: Float64Array, m: number, cell: number): number {
  for (let s = m * SHARES; s < (m + 1) * SHARES; s++) if (cells[s] === cell) return shares[s];
  return 0;
}

/**
 * What the fires radiate far over the bodies in `dt` seconds, `heats` what the flames of each have
 * left to give. One pass of what the bodies would take into the cells, one of each fire over
 * the cells and one out of them: what the bodies take is what the fires give, and no fire gives
 * more than it has.
 */
export function lightByFires(
  rules: Rules,
  far: FireLight,
  fires: readonly Fire[],
  heats: readonly FireHeat[],
  placed: readonly Placed[],
  dt: number,
): void {
  const { members, cells, shares, faces, light, count } = far;
  let coolest = Infinity;
  let hottest = 0;
  for (const { flame } of fires) {
    coolest = Math.min(coolest, flame.temperature);
    hottest = Math.max(hottest, flame.temperature);
  }
  // By cell and axis: W/m² the fires would send there, and that over their own K⁴
  const full = new Float64Array(count * 3);
  const fullOver = new Float64Array(count * 3);
  fires.forEach(({ flame }, source) => {
    const own = flame.temperature ** 4;
    for (let c = 0; c < count * 3; c++) {
      const reaching = flame.radiated * light[source * count * 3 + c];
      full[c] += reaching;
      fullOver[c] += reaching / own;
    }
  });
  // By cell and axis: the m² of black surface that takes the light there, and that times what it
  // sends back, K⁴
  const taking = new Float64Array(count * 3);
  const sending = new Float64Array(count * 3);
  const level = new Float64Array(members.length);
  // By member: its emissivity, and the less the sooner it would be as hot as the fires
  const takes = new Float64Array(members.length);
  members.forEach((index, m) => {
    const { body } = placed[index];
    if (!(body.mass > 0)) return;
    // A body as hot as the flames takes nothing from them, and a hotter one gives them nothing
    level[m] = Math.min(body.temperature, coolest) ** 4;
    if (!(body.temperature < hottest)) return;
    let power = 0;
    for (let s = m * SHARES; s < (m + 1) * SHARES; s++) {
      for (let k = 0; k < 3; k++) {
        const c = cells[s] * 3 + k;
        power += shares[s] * faces[m * 3 + k] * (full[c] - level[m] * fullOver[c]);
      }
    }
    power *= body.emissivity;
    if (!(power > 0)) return;
    const pull = power / (hottest - body.temperature);
    takes[m] = (body.emissivity * heatCrossing(body, power, pull, dt)) / (power * dt);
    for (let s = m * SHARES; s < (m + 1) * SHARES; s++) {
      for (let k = 0; k < 3; k++) {
        const part = shares[s] * takes[m] * faces[m * 3 + k];
        taking[cells[s] * 3 + k] += part;
        sending[cells[s] * 3 + k] += part * level[m];
      }
    }
  });
  // By cell and axis: J/m² the fires send there, and that over their own K⁴
  const sent = new Float64Array(count * 3);
  const over = new Float64Array(count * 3);
  fires.forEach(({ flame }, source) => {
    const from = source * count * 3;
    const own = flame.temperature ** 4;
    let asked = 0;
    for (let c = 0; c < count * 3; c++) asked += light[from + c] * (taking[c] - sending[c] / own);
    asked *= flame.radiated * dt;
    if (!(asked > 0)) return;
    const given = Math.min(asked, heats[source].all);
    heats[source].take(given);
    const each = (flame.radiated * dt * given) / asked;
    for (let c = 0; c < count * 3; c++) {
      sent[c] += each * light[from + c];
      over[c] += (each * light[from + c]) / own;
    }
  });
  members.forEach((index, m) => {
    const { body } = placed[index];
    if (!(takes[m] > 0)) return;
    let heat = 0;
    for (let s = m * SHARES; s < (m + 1) * SHARES; s++) {
      for (let k = 0; k < 3; k++) {
        const c = cells[s] * 3 + k;
        heat += shares[s] * faces[m * 3 + k] * (sent[c] - level[m] * over[c]);
      }
    }
    heat *= takes[m];
    if (heat > 0) giveFlameHeat(rules, body, heat, dt);
  });
}
