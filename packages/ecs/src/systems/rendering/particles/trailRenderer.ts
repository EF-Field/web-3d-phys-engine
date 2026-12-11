import type { VfxTrailRenderer } from '@renderer/assets/vfx/types';
import { mat3, mat4, vec3 } from 'gl-matrix';
import { evalCurve, evalGradient, evalKeyedCurve } from './curves';
import type { TrailKeys } from './effectPose';
import { TrailWriter } from './trails';

// Trail recording thresholds
const SAMPLE_INTERVAL_DISTANCE = 0.1;
const SAMPLE_INTERVAL_TIME = 0.01;
// x, y, z, effect time laid, distance laid at, side x, y, z
const STRIDE = 8;
// VFXTrailRenderer.SmoothIntevalLevel -> splits per metre (Low=0, Middle=1, High=2, VeryHigh=3)
const SMOOTH_DENSITY = [0.1, 1.0, 10.0, 30.0] as const;

function computeTrailU(
  mode: 'stretch' | 'tile',
  stretchByDistance: boolean,
  revertU: boolean,
  worldDist: number,
  totalWorldDist: number,
  localDist: number,
  totalLocalDist: number,
  along: number,
): number {
  if (mode === 'stretch') {
    const u = stretchByDistance && totalLocalDist > 0 ? localDist / totalLocalDist : along;
    return revertU ? 1 - u : u;
  }
  return revertU ? worldDist : totalWorldDist - worldDist;
}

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
  // Last permanently recorded anchor point & time (updated only on new anchor commit, not _ModifyLastPoint)
  private readonly lastRecordPos = vec3.create();
  private lastRecordTime = Number.NaN;
  private firstFrameHandled = false;
  // Cumulative distance to lastRecordPos, plus transient distance from lastRecordPos to current head
  private baseDistance = 0;
  private tempDistance = 0;
  private lifetime = 0;
  private readonly position = vec3.create();
  private readonly side = vec3.create();
  private readonly rotation = mat3.create();
  private readonly color = new Float32Array(4);
  // The written strip's width directions (3 per point) and cumulative world distance (1 per point)
  private readonly sides: number[] = [];
  private readonly cumDistances: number[] = [];
  private readonly u2Values: number[] = [];
  private _uv2Segments = new Float32Array(0);
  // Raw unsmoothed polyline scratch (x, y, z, worldDist, sx, sy, sz per point)
  private readonly raw: number[] = [];
  private readonly dirFrom: number[] = [];
  private readonly dirTo: number[] = [];
  count = 0;
  // The ribbon's head, world space, as last written
  readonly head = vec3.create();
  // The fields an animation clip keys now (EffectPose.trailAt), written by the effect before
  // each step; NaN keeps the authored value
  readonly keys: TrailKeys = { widthScale: Number.NaN, maxDistance: Number.NaN };

  constructor(def: VfxTrailRenderer) {
    this.def = def;
  }

  /** Secondary per-segment UVs `[startU2, endU2, ...]` when `def.useUV2` is enabled. */
  get uv2(): Float32Array {
    return this._uv2Segments;
  }

  reset(): void {
    this.points.length = 0;
    this.hasTail = false;
    this.since = Number.NaN;
    this.lastRecordTime = Number.NaN;
    this.firstFrameHandled = false;
    this.baseDistance = 0;
    this.tempDistance = 0;
    this.count = 0;
    this._uv2Segments = new Float32Array(0);
  }

  /** Whether the trail draws nothing and will lay nothing more after effect time `time`. */
  idle(time: number): boolean {
    const finished = Number.isNaN(this.since)
      ? this.def.enabled === false
      : !(this.local(time) <= this.def.duration);
    if (this.def.staticPoints && this.def.staticPoints.points.length >= 2 && !this.def.staticPoints.isErosionLine) {
      return finished;
    }
    return this.points.length === 0 && finished;
  }

  /**
   * Lays the node's position at effect time `time` (`world`: the node's world matrix then;
   * `active`: its chain is active; `enabled`: component/renderer enabled) and drops what expired.
   */
  step(time: number, world: mat4, active: boolean, enabled = this.def.enabled !== false): void {
    if (!active || !enabled) {
      if (!Number.isNaN(this.since)) this.reset();
      return;
    }
    if (Number.isNaN(this.since)) this.since = time;
    const local = this.local(time);
    const def = this.def;
    if (def.staticPoints && def.staticPoints.points.length >= 2 && !def.staticPoints.isErosionLine) {
      return;
    }
    const duration = def.duration;
    // Guard duration === 0 cleanly and preserve remaining lifetime of existing points past finite duration
    const lifeFrac = duration > 0 ? Math.min(Math.max(local / duration, 0), 1) : 1;
    this.lifetime = def.timeLength * evalCurve(def.timeLengthOverLife, lifeFrac, 0);
    if (local >= 0 && local <= duration) this.lay(time, world);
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
    const sides = this.sides;
    sides.length = 0;
    const cumDistances = this.cumDistances;
    cumDistances.length = 0;
    const u2Values = this.u2Values;
    u2Values.length = 0;
    const raw = this.raw;
    raw.length = 0;

    if (def.enabled === false && Number.isNaN(this.since) && this.points.length === 0) {
      this.count = 0;
      this._uv2Segments = new Float32Array(0);
      return writer.output();
    }

    const RAW_STRIDE = 7;
    const sp = def.staticPoints;
    if (sp && sp.points.length >= 2 && !sp.isErosionLine) {
      this.collectStaticPoints(raw, world);
    } else {
      const p = this.points;
      const nRaw = p.length / STRIDE;
      if (def.smoothTail && this.hasTail && nRaw > 0 && this.lifetime > 0) {
        // The tail slides from the last dropped position to the oldest kept one as it expires
        const t = this.tail;
        const span = p[3] - t[3];
        const f = span > 0 ? Math.min(Math.max((time - this.lifetime - t[3]) / span, 0), 1) : 1;
        raw.push(
          t[0] + (p[0] - t[0]) * f,
          t[1] + (p[1] - t[1]) * f,
          t[2] + (p[2] - t[2]) * f,
          t[4] + (p[4] - t[4]) * f,
          p[5],
          p[6],
          p[7],
        );
      }
      for (let k = 0; k < nRaw; k++) {
        const o = k * STRIDE;
        raw.push(p[o], p[o + 1], p[o + 2], p[o + 4], p[o + 5], p[o + 6], p[o + 7]);
      }
      if (world && nRaw > 0 && this.local(time) <= def.duration) {
        mat4.getTranslation(this.position, world);
        this.sideOf(world);
        const lastCum = p[(nRaw - 1) * STRIDE + 4];
        const liveDist =
          this.baseDistance +
          Math.hypot(
            this.position[0] - this.lastRecordPos[0],
            this.position[1] - this.lastRecordPos[1],
            this.position[2] - this.lastRecordPos[2],
          );
        raw.push(
          this.position[0],
          this.position[1],
          this.position[2],
          Math.max(lastCum, liveDist),
          this.side[0],
          this.side[1],
          this.side[2],
        );
      }
    }

    const add = (
      x: number,
      y: number,
      z: number,
      cumDist: number,
      sx: number,
      sy: number,
      sz: number,
    ) => {
      if (!writer.add(x, y, z)) return;
      cumDistances.push(cumDist);
      sides.push(sx, sy, sz);
      vec3.set(this.head, x, y, z);
    };

    const rawCount = raw.length / RAW_STRIDE;
    const smoothRange = def.smoothBezierRange ?? 0;
    const maxSplits = def.smoothIntervalMaxCount ?? 0;
    if (rawCount >= 2 && smoothRange > 0 && maxSplits > 1) {
      this.emitBezierSmoothed(raw, rawCount, smoothRange, maxSplits, add);
    } else {
      for (let k = 0; k < rawCount; k++) {
        const o = k * RAW_STRIDE;
        add(raw[o], raw[o + 1], raw[o + 2], raw[o + 3], raw[o + 4], raw[o + 5], raw[o + 6]);
      }
    }

    const n = writer.measure();
    this.count = 0;
    if (n < 2) {
      this._uv2Segments = new Float32Array(0);
      return writer.output();
    }
    const total = writer.distanceAt(n - 1);
    const totalWorld = cumDistances[n - 1] ?? total;
    for (let k = 0; k < n; k++) {
      const along = k / (n - 1);
      evalGradient(def.color, along, 0, this.color, 0);
      const d = writer.distanceAt(k);
      const cumD = cumDistances[k];
      const u = computeTrailU(
        def.textureMode,
        def.stretchUVByDistance,
        def.revertTextureU,
        cumD,
        totalWorld,
        d,
        total,
        along,
      );
      writer.setPoint(
        k,
        evalKeyedCurve(def.width, along, 0, this.keys.widthScale, Number.NaN),
        this.color,
        u,
      );
      if (def.useUV2) {
        const u2 = computeTrailU(
          def.textureMode2 ?? def.textureMode,
          def.stretchUVByDistance,
          def.revertTextureU2 ?? false,
          cumD,
          totalWorld,
          d,
          total,
          along,
        );
        u2Values.push(u2);
        writer.setUV2(k, u2);
      }
      if (def.blade || (sp && sp.points.length >= 2 && !sp.isErosionLine)) {
        writer.setSide(k, sides[k * 3], sides[k * 3 + 1], sides[k * 3 + 2]);
      }
    }
    writer.write(def.blade?.anchor ?? (sp && sp.points.length >= 2 && !sp.isErosionLine ? 0.5 : undefined));
    this.count = writer.count;
    if (def.useUV2 && this.count > 0) {
      const uv2 = new Float32Array(this.count * 2);
      for (let s = 0; s < this.count; s++) {
        uv2[s * 2] = u2Values[s];
        uv2[s * 2 + 1] = u2Values[s + 1];
      }
      this._uv2Segments = uv2;
    } else {
      this._uv2Segments = new Float32Array(0);
    }
    return writer.output();
  }

  // Static polyline trail points
  private collectStaticPoints(out: number[], world: mat4 | undefined): void {
    const sp = this.def.staticPoints!;
    const pts = sp.points;
    const m = pts.length;
    const [ox, oy, oz] = sp.centerOffset;
    const hasOffset = ox !== 0 || oy !== 0 || oz !== 0;
    const worldPts: number[] = [];
    for (let i = 0; i < m; i++) {
      vec3.set(this.position, pts[i][0], pts[i][1], pts[i][2]);
      if (!sp.useWorldSpace && world) {
        vec3.transformMat4(this.position, this.position, world);
      }
      if (hasOffset && i > 0) {
        const w = i / (m - 1);
        this.position[0] += ox * w;
        this.position[1] += oy * w;
        this.position[2] += oz * w;
      }
      worldPts.push(this.position[0], this.position[1], this.position[2]);
    }
    // Derive reference up from the node's local Y axis when local-space, else world +Y.
    let ux = 0;
    let uy = 1;
    let uz = 0;
    if (!sp.useWorldSpace && world) {
      const uLen = Math.hypot(world[4], world[5], world[6]);
      if (uLen > 1e-6) {
        ux = world[4] / uLen;
        uy = world[5] / uLen;
        uz = world[6] / uLen;
      }
    }
    // Per-point bladeDir = normalize(cross(tangent, up)), with orthogonal fallback for collinear tangents.
    let staticDist = 0;
    for (let i = 0; i < m; i++) {
      if (i > 0) {
        staticDist += Math.hypot(
          worldPts[i * 3] - worldPts[(i - 1) * 3],
          worldPts[i * 3 + 1] - worldPts[(i - 1) * 3 + 1],
          worldPts[i * 3 + 2] - worldPts[(i - 1) * 3 + 2],
        );
      }
      let sx = 0;
      let sy = 0;
      let sz = 0;
      const addCross = (a: number, b: number) => {
        const tx = worldPts[b * 3] - worldPts[a * 3];
        const ty = worldPts[b * 3 + 1] - worldPts[a * 3 + 1];
        const tz = worldPts[b * 3 + 2] - worldPts[a * 3 + 2];
        let cx = ty * uz - tz * uy;
        let cy = tz * ux - tx * uz;
        let cz = tx * uy - ty * ux;
        let len = Math.hypot(cx, cy, cz);
        if (len <= 1e-6) {
          // Tangent is collinear with ref up; fall back to cross(t, (0, 0, 1)) or (1, 0, 0)
          cx = ty;
          cy = -tx;
          cz = 0;
          len = Math.hypot(cx, cy, cz);
          if (len <= 1e-6) {
            cx = 0;
            cy = -tz;
            cz = ty;
            len = Math.hypot(cx, cy, cz);
          }
        }
        if (len > 1e-6) {
          sx += cx / len;
          sy += cy / len;
          sz += cz / len;
        }
      };
      if (i > 0) addCross(i - 1, i);
      if (i < m - 1) addCross(i, i + 1);
      const slen = Math.hypot(sx, sy, sz);
      if (slen > 1e-6) {
        sx /= slen;
        sy /= slen;
        sz /= slen;
      } else {
        sx = 1;
        sy = 0;
        sz = 0;
      }
      out.push(worldPts[i * 3], worldPts[i * 3 + 1], worldPts[i * 3 + 2], staticDist, sx, sy, sz);
    }
  }

  // Cubic Bezier polyline subdivision
  private emitBezierSmoothed(
    raw: number[],
    m: number,
    range: number,
    maxSplits: number,
    add: (x: number, y: number, z: number, cumDist: number, sx: number, sy: number, sz: number) => void,
  ): void {
    const S = 7;
    const level = this.def.smoothIntervalLevel ?? 0;
    const density = SMOOTH_DENSITY[Math.max(0, Math.min(3, level))] ?? 0.1;
    const dirFrom = this.dirFrom;
    const dirTo = this.dirTo;
    dirFrom.length = m * 3;
    dirTo.length = m * 3;
    for (let i = 0; i < m * 3; i++) {
      dirFrom[i] = 0;
      dirTo[i] = 0;
    }

    if (m === 2) {
      const dx = (raw[S] - raw[0]) * 0.5;
      const dy = (raw[S + 1] - raw[1]) * 0.5;
      const dz = (raw[S + 2] - raw[2]) * 0.5;
      dirTo[0] = dx;
      dirTo[1] = dy;
      dirTo[2] = dz;
      dirFrom[3] = dx;
      dirFrom[4] = dy;
      dirFrom[5] = dz;
    } else {
      dirTo[0] = (raw[S] - raw[0]) * 0.5;
      dirTo[1] = (raw[S + 1] - raw[1]) * 0.5;
      dirTo[2] = (raw[S + 2] - raw[2]) * 0.5;
      for (let i = 1; i < m - 1; i++) {
        const a = (i - 1) * S;
        const b = i * S;
        const c = (i + 1) * S;
        const tx = raw[c] - raw[a];
        const ty = raw[c + 1] - raw[a + 1];
        const tz = raw[c + 2] - raw[a + 2];
        const tlen = Math.hypot(tx, ty, tz);
        const nx = tlen > 1e-6 ? tx / tlen : 0;
        const ny = tlen > 1e-6 ? ty / tlen : 0;
        const nz = tlen > 1e-6 ? tz / tlen : 0;
        const dPrev = Math.hypot(raw[b] - raw[a], raw[b + 1] - raw[a + 1], raw[b + 2] - raw[a + 2]) * 0.5;
        const dNext = Math.hypot(raw[c] - raw[b], raw[c + 1] - raw[b + 1], raw[c + 2] - raw[b + 2]) * 0.5;
        dirFrom[i * 3] = nx * dPrev;
        dirFrom[i * 3 + 1] = ny * dPrev;
        dirFrom[i * 3 + 2] = nz * dPrev;
        dirTo[i * 3] = nx * dNext;
        dirTo[i * 3 + 1] = ny * dNext;
        dirTo[i * 3 + 2] = nz * dNext;
      }
      const prev = (m - 2) * S;
      const last = (m - 1) * S;
      const pTo = (m - 2) * 3;
      const lFrom = (m - 1) * 3;
      dirFrom[lFrom] = (raw[last] - (raw[prev] + dirTo[pTo])) * 0.5;
      dirFrom[lFrom + 1] = (raw[last + 1] - (raw[prev + 1] + dirTo[pTo + 1])) * 0.5;
      dirFrom[lFrom + 2] = (raw[last + 2] - (raw[prev + 2] + dirTo[pTo + 2])) * 0.5;
    }

    add(raw[0], raw[1], raw[2], raw[3], raw[4], raw[5], raw[6]);
    for (let i = 0; i < m - 1; i++) {
      const a = i * S;
      const b = (i + 1) * S;
      const b0x = raw[a];
      const b0y = raw[a + 1];
      const b0z = raw[a + 2];
      const b3x = raw[b];
      const b3y = raw[b + 1];
      const b3z = raw[b + 2];
      const dist = Math.hypot(b3x - b0x, b3y - b0y, b3z - b0z);
      const splits = Math.max(1, Math.min(maxSplits, Math.round(dist * density)));
      const b1x = b0x + dirTo[i * 3] * range;
      const b1y = b0y + dirTo[i * 3 + 1] * range;
      const b1z = b0z + dirTo[i * 3 + 2] * range;
      const b2x = b3x - dirFrom[(i + 1) * 3] * range;
      const b2y = b3y - dirFrom[(i + 1) * 3 + 1] * range;
      const b2z = b3z - dirFrom[(i + 1) * 3 + 2] * range;
      for (let k = 1; k <= splits; k++) {
        const u = k / splits;
        const omt = 1 - u;
        const w0 = omt * omt * omt;
        const w1 = 3 * u * omt * omt;
        const w2 = 3 * u * u * omt;
        const w3 = u * u * u;
        const cumDist = raw[a + 3] + (raw[b + 3] - raw[a + 3]) * u;
        const sx = raw[a + 4] + (raw[b + 4] - raw[a + 4]) * u;
        const sy = raw[a + 5] + (raw[b + 5] - raw[a + 5]) * u;
        const sz = raw[a + 6] + (raw[b + 6] - raw[a + 6]) * u;
        add(
          w0 * b0x + w1 * b1x + w2 * b2x + w3 * b3x,
          w0 * b0y + w1 * b1y + w2 * b2y + w3 * b3y,
          w0 * b0z + w1 * b1z + w2 * b2z + w3 * b3z,
          cumDist,
          sx,
          sy,
          sz,
        );
      }
    }
  }

  // Seconds since the trail's recording window opened (the node switched on, plus `delay`)
  private local(time: number): number {
    return time - this.since - this.def.delay;
  }

  private lay(time: number, world: mat4): void {
    mat4.getTranslation(this.position, world);
    if (!this.firstFrameHandled) {
      this.firstFrameHandled = true;
      if (this.def.recordFirstFramePosition === false) {
        return;
      }
    }
    const p = this.points;
    if (p.length === 0) {
      this.sideOf(world);
      p.push(
        this.position[0],
        this.position[1],
        this.position[2],
        time,
        this.baseDistance,
        this.side[0],
        this.side[1],
        this.side[2],
      );
      vec3.copy(this.lastRecordPos, this.position);
      this.lastRecordTime = time;
      this.tempDistance = 0;
      return;
    }
    const moved = Math.hypot(
      this.position[0] - this.lastRecordPos[0],
      this.position[1] - this.lastRecordPos[1],
      this.position[2] - this.lastRecordPos[2],
    );
    const dt = time - this.lastRecordTime;
    if (moved >= SAMPLE_INTERVAL_DISTANCE - 1e-6 && dt >= SAMPLE_INTERVAL_TIME - 1e-6) {
      this.baseDistance += moved;
      this.tempDistance = 0;
      this.sideOf(world);
      p.push(
        this.position[0],
        this.position[1],
        this.position[2],
        time,
        this.baseDistance,
        this.side[0],
        this.side[1],
        this.side[2],
      );
      vec3.copy(this.lastRecordPos, this.position);
      this.lastRecordTime = time;
    } else if (moved > 0) {
      this.tempDistance = moved;
      if (p.length >= 2 * STRIDE) {
        // _ModifyLastPoint updates the newest recorded point in-place while preserving the
        // initial tail anchor (size >= 2) and keeping m_lastRecordTrailPoint fixed until threshold.
        const last = p.length - STRIDE;
        this.sideOf(world);
        p[last] = this.position[0];
        p[last + 1] = this.position[1];
        p[last + 2] = this.position[2];
        p[last + 4] = this.baseDistance + this.tempDistance;
        p[last + 5] = this.side[0];
        p[last + 6] = this.side[1];
        p[last + 7] = this.side[2];
      }
    }
  }

  // Drops the positions older than the trail's lifetime at `time` or beyond maxDistance of the
  // newest
  private expire(time: number): void {
    const p = this.points;
    const maxDistance = Number.isNaN(this.keys.maxDistance)
      ? this.def.maxDistance
      : this.keys.maxDistance;
    const totalWorld = this.baseDistance + this.tempDistance;
    let k = 0;
    while (
      k < p.length &&
      (p[k + 3] + this.lifetime < time ||
        (maxDistance > 0 && totalWorld - p[k + 4] > maxDistance))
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
