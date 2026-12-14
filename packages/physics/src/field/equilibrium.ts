import type { Vec3 } from '../vec';
import { accelerationAt, converges, potentialOf } from './law';
import { reaches, sample, type Source, type Sum } from './sum';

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

/**
 * The room about a place where a field holds things still, as far as the field is straight
 * there: three directions at right angles, and how far along each the field and gravity together
 * accelerate less than `within`. Wide where the field draws back weakly, a sliver where it draws
 * back hard; without end (Infinity) along a way the field does not change at all.
 */
export interface Calm {
  axes: [Vec3, Vec3, Vec3];
  reach: Vec3;
}

/** The calm of `field` about `at`, a well of it: where it accelerates less than `within`. */
export function calm(field: Sum, at: Vec3, within: number): Calm {
  const h = lengthOf(field.sources, reaching(field, at)) * 1e-3;
  const ahead = [0, 0, 0];
  const behind = [0, 0, 0];
  const q: Vec3 = [0, 0, 0];
  // The slope of the acceleration, made symmetric: a field of potentials has no other part
  const slope = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let k = 0; k < 3; k++) {
    q[0] = at[0];
    q[1] = at[1];
    q[2] = at[2];
    q[k] += h;
    sample(ahead, 0, field, q);
    q[k] -= 2 * h;
    sample(behind, 0, field, q);
    for (let j = 0; j < 3; j++) slope[j * 3 + k] = (ahead[j] - behind[j]) / (2 * h);
  }
  for (let j = 0; j < 3; j++) {
    for (let k = j + 1; k < 3; k++) {
      const mean = (slope[j * 3 + k] + slope[k * 3 + j]) / 2;
      slope[j * 3 + k] = mean;
      slope[k * 3 + j] = mean;
    }
  }
  const turn = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  // Jacobi: turn each pair of axes until the slope has no part across them
  for (let sweep = 0; sweep < 16; sweep++) {
    const across = Math.abs(slope[1]) + Math.abs(slope[2]) + Math.abs(slope[5]);
    const along = Math.abs(slope[0]) + Math.abs(slope[4]) + Math.abs(slope[8]);
    if (across <= along * 1e-12) break;
    for (let j = 0; j < 2; j++) {
      for (let k = j + 1; k < 3; k++) {
        const off = slope[j * 3 + k];
        if (off === 0) continue;
        const theta = (slope[k * 3 + k] - slope[j * 3 + j]) / (2 * off);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.hypot(theta, 1));
        const c = 1 / Math.hypot(t, 1);
        const sn = t * c;
        for (let i = 0; i < 3; i++) {
          const a = slope[i * 3 + j];
          const b = slope[i * 3 + k];
          slope[i * 3 + j] = c * a - sn * b;
          slope[i * 3 + k] = sn * a + c * b;
        }
        for (let i = 0; i < 3; i++) {
          const a = slope[j * 3 + i];
          const b = slope[k * 3 + i];
          slope[j * 3 + i] = c * a - sn * b;
          slope[k * 3 + i] = sn * a + c * b;
        }
        for (let i = 0; i < 3; i++) {
          const a = turn[i * 3 + j];
          const b = turn[i * 3 + k];
          turn[i * 3 + j] = c * a - sn * b;
          turn[i * 3 + k] = sn * a + c * b;
        }
      }
    }
  }
  const axis = (k: number): Vec3 => [turn[k], turn[3 + k], turn[6 + k]];
  const reach = (k: number) => {
    const rate = Math.abs(slope[k * 3 + k]);
    return rate > 0 ? within / rate : Infinity;
  };
  return { axes: [axis(0), axis(1), axis(2)], reach: [reach(0), reach(1), reach(2)] };
}
