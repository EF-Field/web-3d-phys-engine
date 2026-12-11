import type { VfxLineRenderer } from '@renderer/assets/vfx/types';
import { mat4, vec3 } from 'gl-matrix';
import { evalCurve, evalGradient } from './curves';
import type { LineKeys } from './effectPose';
import { TrailWriter } from './trails';

/**
 * Turns a `VfxLineRenderer` into `TRAIL_SEGMENT` records in metre space (`ParticleEffectSimulation`
 * scales positions and widths to world units afterward). Supports `useWorldSpace`, `loop`,
 * `widthMultiplier` (with animated `LineKeys.widthMultiplier`), `widthCurve`, `color`,
 * `textureMode`, and `alignment` (`'view'` or `'transformZ'`).
 */
export class LineRendererSimulation {
  readonly def: VfxLineRenderer;
  private readonly writer = new TrailWriter();
  private readonly point = vec3.create();
  private readonly min = vec3.create();
  private readonly max = vec3.create();
  private readonly color = new Float32Array(4);
  private readonly worldPts: number[] = [];
  private readonly widths: number[] = [];
  private readonly transformZ = vec3.create();
  readonly center = vec3.create();
  readonly keys: LineKeys = { widthMultiplier: Number.NaN, enabled: Number.NaN };
  count = 0;

  constructor(def: VfxLineRenderer) {
    this.def = def;
  }

  write(nodeWorld: mat4): Float32Array {
    const def = this.def;
    const writer = this.writer;
    writer.reset();
    writer.begin();
    this.count = 0;

    const src = def.positions;
    const m = src.length;
    if (m < 2) return writer.output();

    const worldPts = this.worldPts;
    worldPts.length = 0;
    vec3.set(this.min, Infinity, Infinity, Infinity);
    vec3.set(this.max, -Infinity, -Infinity, -Infinity);

    const transformPoint = (idx: number) => {
      vec3.set(this.point, src[idx][0], src[idx][1], src[idx][2]);
      if (!def.useWorldSpace) {
        vec3.transformMat4(this.point, this.point, nodeWorld);
      }
      if (!writer.add(this.point[0], this.point[1], this.point[2])) return false;
      worldPts.push(this.point[0], this.point[1], this.point[2]);
      vec3.min(this.min, this.min, this.point);
      vec3.max(this.max, this.max, this.point);
      return true;
    };

    for (let i = 0; i < m; i++) {
      transformPoint(i);
    }
    const closedLoop = def.loop && m >= 3;
    if (closedLoop) {
      // Closing segment returns from the final vertex back to vertex 0.
      transformPoint(0);
    }

    const n = writer.measure();
    if (n < 2) return writer.output();
    vec3.lerp(this.center, this.min, this.max, 0.5);

    const total = writer.distanceAt(n - 1);
    const widthMul = Number.isNaN(this.keys.widthMultiplier)
      ? def.widthMultiplier
      : this.keys.widthMultiplier;
    const widths = this.widths;
    widths.length = n;

    for (let k = 0; k < n; k++) {
      const d = writer.distanceAt(k);
      const along = total > 0 ? d / total : k / (n - 1);
      const width = widthMul * evalCurve(def.widthCurve, along, 0);
      widths[k] = width;
      evalGradient(def.color, along, 0, this.color, 0);
      const u = TrailWriter.computeTextureU(def.textureMode, k, n, d, total, width);
      writer.setPoint(k, width, this.color, u);
    }

    if (def.alignment === 'transformZ') {
      // TransformZ aligns the ribbon face normal to the node's +Z axis so width runs along
      // cross(+Z, tangent).
      vec3.set(this.transformZ, nodeWorld[8], nodeWorld[9], nodeWorld[10]);
      if (vec3.length(this.transformZ) > 1e-6) vec3.normalize(this.transformZ, this.transformZ);
      else vec3.set(this.transformZ, 0, 0, 1);

      const zx = this.transformZ[0];
      const zy = this.transformZ[1];
      const zz = this.transformZ[2];
      for (let k = 0; k < n; k++) {
        let a: number;
        let b: number;
        if (closedLoop && n > 2 && (k === 0 || k === n - 1)) {
          a = (n - 2) * 3;
          b = 3;
        } else {
          a = Math.max(k - 1, 0) * 3;
          b = Math.min(k + 1, n - 1) * 3;
        }
        const tx = worldPts[b] - worldPts[a];
        const ty = worldPts[b + 1] - worldPts[a + 1];
        const tz = worldPts[b + 2] - worldPts[a + 2];
        let sx = zy * tz - zz * ty;
        let sy = zz * tx - zx * tz;
        let sz = zx * ty - zy * tx;
        let slen = Math.hypot(sx, sy, sz);
        if (slen <= 1e-6) {
          // Collinear with transformZ: fall back to node's +X or world +X/+Y perpendicular.
          sx = nodeWorld[0];
          sy = nodeWorld[1];
          sz = nodeWorld[2];
          slen = Math.hypot(sx, sy, sz);
          if (slen <= 1e-6) {
            sx = 1;
            sy = 0;
            sz = 0;
            slen = 1;
          }
        }
        writer.setSide(k, sx / slen, sy / slen, sz / slen);
      }
      writer.write(0.5, closedLoop);
    } else {
      writer.write(undefined, closedLoop);
    }

    this.count = writer.count;
    return writer.output();
  }
}
