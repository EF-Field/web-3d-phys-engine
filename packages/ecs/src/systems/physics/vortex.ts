import { Physics } from '@physics';
import { vec3 } from 'gl-matrix';
import type { VortexComponent, VortexLoop } from '../../components/physics/VortexComponent';

// J: a vortex whose air has less energy than this has fallen apart into the air around
export const VORTEX_END = 0.1;

/** A vortex's rungs and loops (VortexComponent), as the props' input carries them too. */
export interface VortexRungs {
  root: ArrayLike<number>;
  tip: ArrayLike<number>;
  circulation: ArrayLike<number>;
  core: ArrayLike<number>;
  age: ArrayLike<number>;
}

/**
 * A swing's loops as the one vortex they leave between them: each shares an edge with the one
 * before, turning the other way about it, so what is left is one loop about all the blade swept.
 * It turns with the circulation that carries the loops' impulse (ρ·Γ·A, so their mean by area,
 * m²/s), its core and age the loops' means by area (m, seconds); `area` is in the rungs' units
 * squared. Nothing for a swing that swept no area.
 */
export interface SweptVortex {
  area: number;
  circulation: number;
  core: number;
  age: number;
}

export function sweptVortex(rungs: VortexRungs): SweptVortex | undefined {
  const { root, tip } = rungs;
  let area = 0;
  let circulation = 0;
  let core = 0;
  let age = 0;
  for (let i = 0; i < rungs.age.length; i++) {
    const a = quadArea(root, tip, i, i + 1);
    area += a;
    circulation += rungs.circulation[i] * a;
    core += rungs.core[i] * a;
    age += rungs.age[i] * a;
  }
  if (!(area > 0)) return undefined;
  return { area, circulation: circulation / area, core: core / area, age: age / area };
}

/**
 * Of a swept vortex in air carried by a grid of cells `cell` metres wide (Infinity for none):
 * its core spread as it is now (m) and the circulation of its turning finer than a cell (m²/s).
 * The grid's own flow turns with it at the size of its cells, so of a core whose cross-section
 * is π·a² only the share of a cell's face it does not fill is the vortex's; a core spread over a
 * whole face is the grid's alone.
 */
export function vortexTurning(
  vortex: SweptVortex,
  cell: number,
): { core: number; circulation: number } {
  const { Vortex } = Physics.Fluid;
  const core = Vortex.spreadCore(
    vortex.core,
    vortex.circulation,
    Physics.const.AIR_VISCOSITY,
    vortex.age,
  );
  const fine = 1 - Math.min(1, (Math.PI * core * core) / (cell * cell));
  return { core, circulation: vortex.circulation * fine };
}

/**
 * J, the energy of a swept vortex's turning finer than cells `cell` metres wide, as a ring of
 * its area (in rungs of `unit` world units a metre): it runs out as its core spreads over it.
 */
export function vortexEnergy(vortex: SweptVortex, cell: number, unit: number): number {
  const { core, circulation } = vortexTurning(vortex, cell);
  const radius = Math.sqrt(vortex.area / Math.PI) / unit;
  return Physics.Fluid.Vortex.ringEnergy(Physics.const.AIR_DENSITY, circulation, radius, core);
}

/**
 * Whether a vortex has fallen apart, its energy under VORTEX_END, in air carried by cells `cell`
 * metres wide.
 */
export function vortexSpent(rungs: VortexRungs, cell: number, unit: number): boolean {
  const vortex = sweptVortex(rungs);
  return !vortex || vortexEnergy(vortex, cell, unit) < VORTEX_END;
}

/**
 * Adds the loop a blade shed over a frame (world units relative to the vortex's entity) to its
 * swing's vortex, of `circulation` m²/s and a core `core` m thick: whether it followed on from
 * the last rung (within `near` world units), so it is of this vortex. One that does not is
 * left out: its swing starts a vortex of its own there. A vortex with no loop yet takes any.
 */
export function shedLoop(
  vortex: VortexComponent,
  loop: VortexLoop,
  circulation: number,
  core: number,
  near: number,
): boolean {
  const [rootBefore, rootNow, tipNow, tipBefore] = loop;
  if (vortex.age.length === 0) {
    vortex.root = [rootBefore[0], rootBefore[1], rootBefore[2]];
    vortex.tip = [tipBefore[0], tipBefore[1], tipBefore[2]];
  } else if (
    distance(vortex.lastRoot, rootBefore) > near ||
    distance(vortex.lastTip, tipBefore) > near
  ) {
    return false;
  }
  vortex.root.push(rootNow[0], rootNow[1], rootNow[2]);
  vortex.tip.push(tipNow[0], tipNow[1], tipNow[2]);
  vortex.circulation.push(circulation);
  vortex.core.push(core);
  vortex.age.push(0);
  vortex.lastRoot = [rootNow[0], rootNow[1], rootNow[2]];
  vortex.lastTip = [tipNow[0], tipNow[1], tipNow[2]];
  return true;
}

/**
 * Carries a vortex's rungs over `dt` seconds at the air's velocity where each lies, `at(out,
 * point)` (world units a second at a world point), its entity standing at `position`.
 */
export function driftVortex(
  vortex: VortexComponent,
  position: ArrayLike<number>,
  at: (out: vec3, point: vec3) => vec3,
  dt: number,
): void {
  const point = vec3.create();
  const flow = vec3.create();
  for (const nodes of [vortex.root, vortex.tip]) {
    for (let i = 0; i < nodes.length; i += 3) {
      vec3.set(
        point,
        position[0] + nodes[i],
        position[1] + nodes[i + 1],
        position[2] + nodes[i + 2],
      );
      at(flow, point);
      for (let k = 0; k < 3; k++) nodes[i + k] += flow[k] * dt;
    }
  }
}

function distance(a: ArrayLike<number>, b: ArrayLike<number>): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

// The area of the quad between rungs i and j: half its diagonals' cross product
function quadArea(root: ArrayLike<number>, tip: ArrayLike<number>, i: number, j: number): number {
  const d1 = [0, 1, 2].map((k) => tip[3 * j + k] - root[3 * i + k]);
  const d2 = [0, 1, 2].map((k) => tip[3 * i + k] - root[3 * j + k]);
  return (
    0.5 *
    Math.hypot(
      d1[1] * d2[2] - d1[2] * d2[1],
      d1[2] * d2[0] - d1[0] * d2[2],
      d1[0] * d2[1] - d1[1] * d2[0],
    )
  );
}
