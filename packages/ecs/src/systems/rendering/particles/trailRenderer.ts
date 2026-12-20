import type { VfxTrailRenderer } from '@renderer/assets/vfx/types';
import { mat3, mat4, vec3 } from 'gl-matrix';
import { evalCurve, evalGradient, evalKeyedCurve } from './curves';
import type { TrailKeys } from './effectPose';
import { TrailWriter } from './trails';

// A move shorter than this lays no position: a trail standing still keeps its old ones
const MIN_MOVE = 1e-4;
// x, y, z, effect time laid, distance laid at, side x, y, z
const STRIDE = 8;

/**
 * One VfxTrailRenderer's positions and its ribbon. `step` lays the node's position at an effect
 * time (every simulation step, so the trail follows the motion at the simulation's rate,
 * whatever the frame rate) and drops the positions that expired or fell beyond `maxDistance`;
 * `write` turns them, and the node's position this frame as the head, into TRAIL_SEGMENT
 * records in world space.
 */
export class TrailRendererSimulation {
  readonly def: VfxTrailRenderer;
  private readonly writer = new TrailWriter();
  private points: number[] = [];
  // The last position dropped from the tail (smoothTail slides the tail from it)
  private readonly tail = new Float64Array(STRIDE);
  private hasTail = false;
  // Effect time the node was switched on; NaN while it is off
  private since = Number.NaN;
  // Distance the node has travelled while laying positions
  private travelled = 0;
  private lifetime = 0;
  private readonly position = vec3.create();
  private readonly side = vec3.create();
  private readonly rotation = mat3.create();
  private readonly color = new Float32Array(4);
  // The written strip's width directions, 3 per point
  private readonly sides: number[] = [];
  count = 0;
  // The ribbon's head, world space, as last written
  readonly head = vec3.create();
  // The fields an animation clip keys now (EffectPose.trailAt), written by the effect before
  // each step; NaN keeps the authored value
  readonly keys: TrailKeys = { widthScale: Number.NaN, maxDistance: Number.NaN };

  constructor(def: VfxTrailRenderer) {
    this.def = def;
  }

  reset(): void {
    this.points.length = 0;
    this.hasTail = false;
    this.since = Number.NaN;
    this.travelled = 0;
    this.count = 0;
  }

  /** Whether the trail draws nothing and will lay nothing more after effect time `time`. */
  idle(time: number): boolean {
    return this.points.length === 0 && !(this.local(time) <= this.def.duration);
  }

  /**
   * Lays the node's position at effect time `time` (`world`: the node's world matrix then;
   * `active`: its chain is active) and drops what expired.
   */
  step(time: number, world: mat4, active: boolean): void {
    if (!active) {
      if (!Number.isNaN(this.since)) this.reset();
      return;
    }
    if (Number.isNaN(this.since)) this.since = time;
    const local = this.local(time);
    const def = this.def;
    this.lifetime =
      local > def.duration
        ? 0
        : def.timeLength *
          evalCurve(def.timeLengthOverLife, Math.min(Math.max(local / def.duration, 0), 1), 0);
    if (local >= 0 && local <= def.duration) this.lay(time, world);
    this.expire(time);
  }

  /**
   * Writes the ribbon at effect time `time`, its head at `world` (the node's world matrix this
   * frame; omitted: the last position laid). Returns the segment records; `count` is their
   * number.
   */
  write(time: number, world: mat4 | undefined): Float32Array {
    const def = this.def;
    const writer = this.writer;
    writer.reset();
    writer.begin();
    const p = this.points;
    let n = p.length / STRIDE;
    const sides = this.sides;
    sides.length = 0;
    const add = (x: number, y: number, z: number, sx: number, sy: number, sz: number) => {
      if (!writer.add(x, y, z)) return;
      sides.push(sx, sy, sz);
      vec3.set(this.head, x, y, z);
    };
    if (def.smoothTail && this.hasTail && n > 0 && this.lifetime > 0) {
      // The tail slides from the last dropped position to the oldest kept one as it expires
      const t = this.tail;
      const span = p[3] - t[3];
      const f = span > 0 ? Math.min(Math.max((time - this.lifetime - t[3]) / span, 0), 1) : 1;
      add(
        t[0] + (p[0] - t[0]) * f,
        t[1] + (p[1] - t[1]) * f,
        t[2] + (p[2] - t[2]) * f,
        p[5],
        p[6],
        p[7],
      );
    }
    for (let k = 0; k < n; k++) {
      const o = k * STRIDE;
      add(p[o], p[o + 1], p[o + 2], p[o + 5], p[o + 6], p[o + 7]);
    }
    if (world && n > 0 && this.local(time) <= def.duration) {
      mat4.getTranslation(this.position, world);
      this.sideOf(world);
      add(
        this.position[0],
        this.position[1],
        this.position[2],
        this.side[0],
        this.side[1],
        this.side[2],
      );
    }
    n = writer.measure();
    this.count = 0;
    if (n < 2) return writer.output();
    const total = writer.distanceAt(n - 1);
    for (let k = 0; k < n; k++) {
      const along = k / (n - 1);
      evalGradient(def.color, along, 0, this.color, 0);
      const d = writer.distanceAt(k);
      let u: number;
      if (def.textureMode === 'stretch') {
        u = def.stretchUVByDistance && total > 0 ? d / total : along;
      } else {
        u = def.revertTextureU ? d : total - d;
      }
      writer.setPoint(
        k,
        evalKeyedCurve(def.width, along, 0, this.keys.widthScale, Number.NaN),
        this.color,
        u,
      );
      if (def.blade) writer.setSide(k, sides[k * 3], sides[k * 3 + 1], sides[k * 3 + 2]);
    }
    writer.write(def.blade?.anchor);
    this.count = writer.count;
    return writer.output();
  }

  // Seconds since the trail's recording window opened (the node switched on, plus `delay`)
  private local(time: number): number {
    return time - this.since - this.def.delay;
  }

  private lay(time: number, world: mat4): void {
    mat4.getTranslation(this.position, world);
    const p = this.points;
    const n = p.length;
    if (n > 0) {
      const moved = Math.hypot(
        this.position[0] - p[n - STRIDE],
        this.position[1] - p[n - STRIDE + 1],
        this.position[2] - p[n - STRIDE + 2],
      );
      if (moved < MIN_MOVE) return;
      this.travelled += moved;
    }
    this.sideOf(world);
    p.push(
      this.position[0],
      this.position[1],
      this.position[2],
      time,
      this.travelled,
      this.side[0],
      this.side[1],
      this.side[2],
    );
  }

  // Drops the positions older than the trail's lifetime at `time` or beyond maxDistance of the
  // newest
  private expire(time: number): void {
    const p = this.points;
    const maxDistance = Number.isNaN(this.keys.maxDistance)
      ? this.def.maxDistance
      : this.keys.maxDistance;
    let k = 0;
    while (
      k < p.length &&
      (p[k + 3] + this.lifetime < time || this.travelled - p[k + 4] > maxDistance)
    ) {
      k += STRIDE;
    }
    if (k === 0) return;
    for (let i = 0; i < STRIDE; i++) this.tail[i] = p[k - STRIDE + i];
    this.hasTail = true;
    p.splice(0, k);
  }

  // The blade's width direction at `world`, unit, into `side`
  private sideOf(world: mat4): void {
    const axis = this.def.blade?.axis;
    if (!axis) return;
    vec3.set(this.side, axis[0], axis[1], axis[2]);
    vec3.transformMat3(this.side, this.side, mat3.fromMat4(this.rotation, world));
    vec3.normalize(this.side, this.side);
  }
}
