import type { VfxTrails } from '@renderer/assets/vfx/types';
import { PARTICLE_INSTANCE_FLOATS, TRAIL_SEGMENT } from '@renderer/frame/types';
import { evalCurve, evalGradient } from './curves';

// Points closer than this are one point: a zero-length segment has no direction
const COINCIDENT = 1e-6;

/** The path a particle has laid (VfxTrails mode 'particles'). */
export interface TrailPath {
  // x, y, z, expiry (system seconds), oldest first, in the system's trail space
  points: number[];
  // Most recently retired point before the oldest kept one, used for smooth tail interpolation
  tail: [number, number, number, number];
  hasTail: boolean;
  random: number;
  // The step its particle was last seen alive; a trail outliving its particle keeps the last
  // width and color it was drawn with
  seen: number;
  alive: boolean;
  size: number;
  ageFraction: number;
  color: [number, number, number, number];
}

/** The paths of a system's particles, by particle id. */
export class TrailPaths {
  readonly paths = new Map<number, TrailPath>();

  clear(): void {
    this.paths.clear();
  }

  /** The path of particle `id`, created on its first point. */
  of(id: number, random: number): TrailPath {
    let path = this.paths.get(id);
    if (!path) {
      path = {
        points: [],
        tail: [0, 0, 0, 0],
        hasTail: false,
        random,
        seen: 0,
        alive: true,
        size: 1,
        ageFraction: 0,
        color: [1, 1, 1, 1],
      };
      this.paths.set(id, path);
    }
    return path;
  }

  /** Lays point (x, y, z) living until `expiry` unless the last one is within `minDistance`. */
  static lay(
    path: TrailPath,
    x: number,
    y: number,
    z: number,
    expiry: number,
    minDistance: number,
  ): void {
    const p = path.points;
    const n = p.length;
    if (n > 0) {
      const dx = x - p[n - 4];
      const dy = y - p[n - 3];
      const dz = z - p[n - 2];
      if (dx * dx + dy * dy + dz * dz < Math.max(minDistance, COINCIDENT) ** 2) return;
    }
    p.push(x, y, z, expiry);
  }

  /** Moves every point's expiry by `seconds` (the system clock was rewound). */
  shift(seconds: number): void {
    for (const path of this.paths.values()) {
      for (let k = 3; k < path.points.length; k += 4) path.points[k] += seconds;
      if (path.hasTail) path.tail[3] += seconds;
    }
  }

  /**
   * Drops the points expired at `time` and the trails of particles not seen at `step` (or, for
   * trails that outlive their particles, once their last point is gone).
   */
  sweep(time: number, step: number, dieWithParticles: boolean): void {
    for (const [id, path] of this.paths) {
      if (path.seen !== step) {
        path.alive = false;
        if (dieWithParticles) {
          this.paths.delete(id);
          continue;
        }
      }
      const p = path.points;
      let k = 0;
      while (k < p.length && p[k + 3] <= time) k += 4;
      if (k > 0) {
        const last = k - 4;
        path.tail[0] = p[last];
        path.tail[1] = p[last + 1];
        path.tail[2] = p[last + 2];
        path.tail[3] = p[last + 3];
        path.hasTail = true;
        p.splice(0, k);
      }
      if (!path.alive && p.length === 0) this.paths.delete(id);
    }
  }
}

/**
 * Turns trail strips into TRAIL_SEGMENT records. A strip is begun, given its points in world
 * space, measured, styled per point and written as one segment between each pair of
 * consecutive points. A particle trail (`def`) gives its points head first and is styled by
 * their u (0 at the head, 1 at the tail, stylePoint); a strip without a def is styled point by
 * point (setPoint).
 */
export class TrailWriter {
  private readonly def: VfxTrails | undefined;
  private points = new Float32Array(0); // 3
  private widths = new Float32Array(0);
  private colors = new Float32Array(0); // 4
  private distance = new Float32Array(0); // cumulative from the first point
  private tangents = new Float32Array(0); // 3
  private us = new Float32Array(0);
  private u2s = new Float32Array(0);
  private sides = new Float32Array(0); // 3
  private pointCount = 0;
  private capacity = 0;
  private length = 0;
  private readonly style = new Float32Array(4);

  private instances = new Float32Array(0);
  private view = new Float32Array(0);
  count = 0;

  constructor(def?: VfxTrails) {
    this.def = def;
  }

  /** Starts this frame's segments. */
  reset(): void {
    this.count = 0;
  }

  /** The segments written since the reset. */
  output(): Float32Array {
    const floats = this.count * PARTICLE_INSTANCE_FLOATS;
    if (this.view.length !== floats) this.view = this.instances.subarray(0, floats);
    return this.view;
  }

  begin(): void {
    this.pointCount = 0;
  }

  /** Adds the strip's next point; one on top of the previous point is dropped (false). */
  add(x: number, y: number, z: number): boolean {
    const n = this.pointCount;
    if (n > 0) {
      const o = (n - 1) * 3;
      const dx = x - this.points[o];
      const dy = y - this.points[o + 1];
      const dz = z - this.points[o + 2];
      if (dx * dx + dy * dy + dz * dz < COINCIDENT * COINCIDENT) return false;
    }
    if (n === this.capacity) this.growPoints();
    this.points[n * 3] = x;
    this.points[n * 3 + 1] = y;
    this.points[n * 3 + 2] = z;
    this.pointCount = n + 1;
    return true;
  }

  /** Measures the strip; returns its point count. */
  measure(): number {
    const n = this.pointCount;
    const p = this.points;
    let total = 0;
    for (let k = 0; k < n; k++) {
      if (k > 0) {
        const a = (k - 1) * 3;
        const b = k * 3;
        total += Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]);
      }
      this.distance[k] = total;
    }
    this.length = total;
    return n;
  }

  /** Point `k`'s distance along the strip from its first point; measured. */
  distanceAt(k: number): number {
    return this.distance[k];
  }

  /** Point `k`'s position along the strip, 0 at the head and 1 at the tail. */
  along(k: number): number {
    return this.length > 0 ? this.distance[k] / this.length : 0;
  }

  /**
   * Styles point `k`: widthOverTrail and colorOverTrail at its u, times the particle's `size`
   * (when the size affects the width), colorOverLifetime at `ageFraction`, and the particle's
   * `color` (when inherited).
   */
  stylePoint(
    k: number,
    random: number,
    size: number,
    ageFraction: number,
    color: ArrayLike<number>,
    colorOffset: number,
  ): void {
    const def = this.def;
    if (!def) return;
    const u = this.along(k);
    this.widths[k] = evalCurve(def.widthOverTrail, u, random) * (def.sizeAffectsWidth ? size : 1);
    const c = k * 4;
    evalGradient(def.colorOverTrail, u, random, this.colors, c);
    evalGradient(def.colorOverLifetime, ageFraction, random, this.style, 0);
    for (let i = 0; i < 4; i++) {
      this.colors[c + i] *= this.style[i] * (def.inheritParticleColor ? color[colorOffset + i] : 1);
    }
  }

  /** Styles point `k` of a strip without a def: its full width, its color and its texture u. */
  setPoint(k: number, width: number, color: ArrayLike<number>, u: number): void {
    this.widths[k] = width;
    for (let i = 0; i < 4; i++) this.colors[k * 4 + i] = color[i];
    this.us[k] = u;
    this.u2s[k] = 0;
  }

  /** Secondary texture U coordinate at point `k` (`TRAIL_SEGMENT.startU2` / `endU2`). */
  setUV2(k: number, u2: number): void {
    this.u2s[k] = u2;
  }

  /** The direction point `k`'s width spans, for a strip written with an anchor. */
  setSide(k: number, x: number, y: number, z: number): void {
    this.sides[k * 3] = x;
    this.sides[k * 3 + 1] = y;
    this.sides[k * 3 + 2] = z;
  }

  /**
   * Writes the measured, styled strip as segments. With an `anchor` the strip spans each
   * point's side (setSide) instead of facing the camera, the point `anchor` of the way across
   * (TRAIL_SEGMENT.anchor); the batch draws it with 'local' alignment. `closedLoop` keeps the
   * start/end seam tangents continuous when the last point closes back onto the first.
   */
  write(anchor?: number, closedLoop = false): void {
    const n = this.pointCount;
    if (n < 2) return;
    this.computeTangents(n, closedLoop);
    this.ensureSegments(this.count + n - 1);
    const out = this.instances;
    const S = TRAIL_SEGMENT;
    const p = this.points;
    const t = anchor === undefined ? this.tangents : this.sides;
    for (let k = 0; k < n - 1; k++) {
      const o = (this.count + k) * PARTICLE_INSTANCE_FLOATS;
      const a = k * 3;
      const b = a + 3;
      for (let i = 0; i < 3; i++) {
        out[o + S.start + i] = p[a + i];
        out[o + S.end + i] = p[b + i];
        out[o + S.startTangent + i] = t[a + i];
        out[o + S.endTangent + i] = t[b + i];
      }
      out[o + S.width] = this.widths[k];
      out[o + S.width + 1] = this.widths[k + 1];
      out[o + S.anchor] = anchor ?? 0.5;
      out[o + S.startU] = this.textureU(k, n);
      out[o + S.endU] = this.textureU(k + 1, n);
      out[o + S.startU2] = this.u2s[k];
      out[o + S.endU2] = this.u2s[k + 1];
      for (let i = 0; i < 4; i++) {
        out[o + S.startColor + i] = this.colors[k * 4 + i];
        out[o + S.endColor + i] = this.colors[(k + 1) * 4 + i];
      }
    }
    this.count += n - 1;
  }

  /**
   * Computes segment U along a strip of `n` points for Unity `LineTextureMode` /
   * `ParticleSystemTrailTextureMode`.
   */
  static computeTextureU(
    mode: VfxTrails['textureMode'],
    k: number,
    n: number,
    distance: number,
    totalLength: number,
    width: number,
  ): number {
    switch (mode) {
      case 'tile':
        return distance / Math.max(Math.abs(width), 1e-4);
      case 'distributePerSegment':
        return n > 1 ? k / (n - 1) : 0;
      case 'repeatPerSegment':
        return k;
      default:
        return totalLength > 0 ? distance / totalLength : n > 1 ? k / (n - 1) : 0;
    }
  }

  private textureU(k: number, n: number): number {
    if (!this.def) return this.us[k];
    return TrailWriter.computeTextureU(
      this.def.textureMode,
      k,
      n,
      this.distance[k],
      this.length,
      this.widths[k],
    );
  }

  // The direction along the strip at each point: toward the next point from the previous one,
  // so the two segments that share a point turn their edges about the same axis there
  private computeTangents(n: number, closedLoop: boolean): void {
    const p = this.points;
    const t = this.tangents;
    for (let k = 0; k < n; k++) {
      let a: number;
      let b: number;
      if (closedLoop && n > 2 && (k === 0 || k === n - 1)) {
        // Closing point duplicates p[0]; span from p[n - 2] through p[0] to p[1] for seamless miter.
        a = (n - 2) * 3;
        b = 3;
      } else {
        a = Math.max(k - 1, 0) * 3;
        b = Math.min(k + 1, n - 1) * 3;
      }
      const x = p[b] - p[a];
      const y = p[b + 1] - p[a + 1];
      const z = p[b + 2] - p[a + 2];
      const length = Math.hypot(x, y, z) || 1;
      t[k * 3] = x / length;
      t[k * 3 + 1] = y / length;
      t[k * 3 + 2] = z / length;
    }
  }

  private growPoints(): void {
    const capacity = Math.max(16, this.capacity * 2);
    const grow = (from: Float32Array, stride: number) => {
      const to = new Float32Array(capacity * stride);
      to.set(from);
      return to;
    };
    this.points = grow(this.points, 3);
    this.widths = grow(this.widths, 1);
    this.colors = grow(this.colors, 4);
    this.distance = grow(this.distance, 1);
    this.tangents = grow(this.tangents, 3);
    this.us = grow(this.us, 1);
    this.u2s = grow(this.u2s, 1);
    this.sides = grow(this.sides, 3);
    this.capacity = capacity;
  }

  private ensureSegments(segments: number): void {
    const floats = segments * PARTICLE_INSTANCE_FLOATS;
    if (this.instances.length >= floats) return;
    const to = new Float32Array(Math.max(floats, this.instances.length * 2));
    to.set(this.instances);
    this.instances = to;
  }
}
