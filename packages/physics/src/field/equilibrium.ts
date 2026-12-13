import type { Vec3 } from '../vec';
import { accelerationAt, converges, potentialOf } from './law';
import { reaches, type Source, type Sum } from './sum';

/**
 * A place where what a field reaches comes to rest: the sum of the sources and gravity is nothing
 * there and draws back what strays from it. A property of the field, the same for every mass.
 */
export interface Well {
  at: Vec3;
  // The sources that make it, by index in the field
  sources: number[];
}

const STEPS = 40;
const ROUNDS = 4;

/**
 * The wells of `field` under `gravity` (down -y): from each source that converges, down the
 * potential of the sources that reach where it has come to, until nothing accelerates there.
 * Sources of one well give it once. A field whose pull nothing balances has none.
 */
export function wells(field: Sum, gravity: number): Well[] {
  const found: Well[] = [];
  const { sources } = field;
  for (let i = 0; i < sources.length; i++) {
    if (!converges(sources[i].law)) continue;
    const at: Vec3 = [...sources[i].at];
    let active = reaching(field, at);
    let settled = false;
    for (let round = 0; round < ROUNDS && active.length > 0; round++) {
      settled = descend(at, sources, active, gravity);
      const now = reaching(field, at);
      if (same(now, active)) break;
      active = now;
      settled = false;
    }
    if (!settled) continue;
    const span = lengthOf(sources, active);
    const known = found.some(
      (well) => Math.hypot(well.at[0] - at[0], well.at[1] - at[1], well.at[2] - at[2]) < span,
    );
    if (!known) found.push({ at, sources: active });
  }
  return found;
}

function reaching(field: Sum, p: Vec3): number[] {
  const active: number[] = [];
  for (let i = 0; i < field.sources.length; i++) if (reaches(field, i, p)) active.push(i);
  return active;
}

function same(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

// The length the sources' laws vary over: the smallest core of the radial ones
function lengthOf(sources: readonly Source[], active: number[]): number {
  let length = Infinity;
  for (const i of active) {
    const law = sources[i].law;
    if (law.kind === 'radial' && law.core > 0) length = Math.min(length, law.core);
  }
  return Number.isFinite(length) ? length : 1;
}

const one = [0, 0, 0];

// What a mass at `p` is accelerated by: the active sources and gravity, their regions aside
function force(out: number[], sources: readonly Source[], active: number[], g: number, p: Vec3) {
  out[0] = 0;
  out[1] = -g;
  out[2] = 0;
  for (const i of active) {
    accelerationAt(one, 0, sources[i].law, sources[i].at, p);
    out[0] += one[0];
    out[1] += one[1];
    out[2] += one[2];
  }
}

function height(sources: readonly Source[], active: number[], g: number, p: Vec3): number {
  let total = g * p[1];
  for (const i of active) total += potentialOf(sources[i].law, sources[i].at, p);
  return total;
}

// Moves `p` down the active sources' potential to where nothing accelerates; whether it got there.
// Newton steps on the force's slope where the potential is a bowl, down the force where it is
// not, each shortened until it lowers the potential.
function descend(p: Vec3, sources: readonly Source[], active: number[], g: number): boolean {
  const span = lengthOf(sources, active);
  const h = span * 1e-4;
  const f = [0, 0, 0];
  const ahead = [0, 0, 0];
  const behind = [0, 0, 0];
  const slope = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  const q: Vec3 = [0, 0, 0];
  let scale = g;
  for (const i of active) {
    const law = sources[i].law;
    scale = Math.max(
      scale,
      law.kind === 'radial' ? Math.abs(law.strength) : Math.hypot(...law.acceleration),
    );
  }
  const still = scale * 1e-9;
  for (let step = 0; step < STEPS; step++) {
    force(f, sources, active, g, p);
    const size = Math.hypot(f[0], f[1], f[2]);
    if (size <= still) return true;
    // The potential's curvature: minus the force's slope, by central differences
    for (let k = 0; k < 3; k++) {
      q[0] = p[0];
      q[1] = p[1];
      q[2] = p[2];
      q[k] += h;
      force(ahead, sources, active, g, q);
      q[k] -= 2 * h;
      force(behind, sources, active, g, q);
      for (let j = 0; j < 3; j++) slope[j * 3 + k] = -(ahead[j] - behind[j]) / (2 * h);
    }
    const trace = slope[0] + slope[4] + slope[8];
    const lift = Math.max(trace, scale / span) * 1e-9;
    slope[0] += lift;
    slope[4] += lift;
    slope[8] += lift;
    const d = solve(slope, f);
    // Not a bowl here, or no slope at all: go down the force, a core's length at most
    if (!d || d[0] * f[0] + d[1] * f[1] + d[2] * f[2] <= 0) {
      const along = span / size;
      q[0] = f[0] * along;
      q[1] = f[1] * along;
      q[2] = f[2] * along;
    } else {
      q[0] = d[0];
      q[1] = d[1];
      q[2] = d[2];
    }
    const from = height(sources, active, g, p);
    let taken = false;
    for (let t = 1; t > 1e-6; t /= 2) {
      const next: Vec3 = [p[0] + q[0] * t, p[1] + q[1] * t, p[2] + q[2] * t];
      if (height(sources, active, g, next) < from) {
        p[0] = next[0];
        p[1] = next[1];
        p[2] = next[2];
        taken = true;
        break;
      }
    }
    if (!taken) break;
  }
  force(f, sources, active, g, p);
  return Math.hypot(f[0], f[1], f[2]) <= scale * 1e-6;
}

// x of m·x = b for a 3×3 m in rows, by Cramer's rule; nothing for a singular one
function solve(m: number[], b: number[]): number[] | undefined {
  const [a, bb, c, d, e, f, g, h, i] = m;
  const det = a * (e * i - f * h) - bb * (d * i - f * g) + c * (d * h - e * g);
  if (!(Math.abs(det) > 1e-300)) return undefined;
  const [x, y, z] = b;
  return [
    (x * (e * i - f * h) - bb * (y * i - f * z) + c * (y * h - e * z)) / det,
    (a * (y * i - f * z) - x * (d * i - f * g) + c * (d * z - y * g)) / det,
    (a * (e * z - y * h) - bb * (d * z - y * g) + x * (d * h - e * g)) / det,
  ];
}
