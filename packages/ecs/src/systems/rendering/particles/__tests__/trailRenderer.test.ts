import type { VfxTrailRenderer } from '@renderer/assets/vfx/types';
import { PARTICLE_INSTANCE_FLOATS, TRAIL_SEGMENT } from '@renderer/frame/types';
import { mat4 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { TrailRendererSimulation } from '../trailRenderer';
import { effect, IDENTITY, simulate } from './fixtures';

const constant = (value: number) => ({ kind: 'const' as const, value });

function trail(overrides: Partial<VfxTrailRenderer> = {}): VfxTrailRenderer {
  return {
    node: 0,
    material: 'fx',
    delay: 0,
    duration: 100,
    timeLength: 100,
    timeLengthOverLife: constant(1),
    maxDistance: 1000,
    width: constant(0.5),
    color: { kind: 'gradient', samples: [0, 0, 0, 0, 1, 1, 1, 1] },
    textureMode: 'stretch',
    stretchUVByDistance: false,
    revertTextureU: false,
    smoothTail: false,
    sortingOrder: 0,
    ...overrides,
  };
}

const at = (x: number) => mat4.fromTranslation(mat4.create(), [x, 0, 0]);

// Lays the node moving along +x at 1 unit/s, a position every 0.1 s, from 0 to `until`
function sweep(sim: TrailRendererSimulation, until: number): void {
  for (let t = 0; t <= until + 1e-9; t += 0.1) sim.step(t, at(t), true);
}

function segment(out: Float32Array, i: number, field: number): number {
  return out[i * PARTICLE_INSTANCE_FLOATS + field];
}

describe('TrailRendererSimulation', () => {
  it('draws from its oldest position to the head, colored and textured from old to new', () => {
    const sim = new TrailRendererSimulation(trail());
    sweep(sim, 1);
    const out = sim.write(1, at(1));
    expect(sim.count).toBe(10);
    expect(segment(out, 0, TRAIL_SEGMENT.start)).toBeCloseTo(0, 6);
    expect(segment(out, 9, TRAIL_SEGMENT.end)).toBeCloseTo(1, 6);
    expect(segment(out, 0, TRAIL_SEGMENT.startU)).toBe(0);
    expect(segment(out, 9, TRAIL_SEGMENT.endU)).toBe(1);
    expect(segment(out, 0, TRAIL_SEGMENT.startColor + 3)).toBe(0);
    expect(segment(out, 9, TRAIL_SEGMENT.endColor + 3)).toBe(1);
    expect(segment(out, 0, TRAIL_SEGMENT.width)).toBe(0.5);
  });

  it('drops positions older than its lifetime, and beyond its length', () => {
    const timed = new TrailRendererSimulation(trail({ timeLength: 0.25 }));
    sweep(timed, 1);
    timed.write(1, undefined);
    expect(timed.count).toBe(2);
    const short = new TrailRendererSimulation(trail({ maxDistance: 0.35 }));
    sweep(short, 1);
    short.write(1, undefined);
    expect(short.count).toBe(3);
    // maxDistance <= 0 means unlimited distance (do not expire moved points)
    const unlimited = new TrailRendererSimulation(trail({ maxDistance: 0 }));
    sweep(unlimited, 1);
    unlimited.write(1, undefined);
    expect(unlimited.count).toBe(10);
  });

  it('runs out once its duration is up, and records only inside its window', () => {
    const sim = new TrailRendererSimulation(trail({ delay: 0.2, duration: 0.5, timeLength: 0.4 }));
    sweep(sim, 0.6);
    const out = sim.write(0.6, undefined);
    expect(segment(out, 0, TRAIL_SEGMENT.start)).toBeCloseTo(0.2, 6);
    sweep(sim, 1);
    const after = sim.write(1, undefined);
    // Recording stops past delay + duration (0.7) while existing points fade out over timeLength
    expect(segment(after, sim.count - 1, TRAIL_SEGMENT.end)).toBeCloseTo(0.7, 6);
    expect(sim.idle(1)).toBe(false);
    sweep(sim, 1.2);
    expect(sim.idle(1.2)).toBe(true);
  });

  it('tiles u in world units back from the head', () => {
    const sim = new TrailRendererSimulation(trail({ textureMode: 'tile' }));
    sweep(sim, 1);
    const out = sim.write(1, undefined);
    expect(segment(out, 0, TRAIL_SEGMENT.startU)).toBeCloseTo(1, 5);
    expect(segment(out, 9, TRAIL_SEGMENT.endU)).toBeCloseTo(0, 5);
  });

  it('spans a blade along the node axis, anchored', () => {
    const sim = new TrailRendererSimulation(trail({ blade: { axis: [0, 1, 0], anchor: 0 } }));
    sweep(sim, 1);
    const out = sim.write(1, undefined);
    expect(segment(out, 0, TRAIL_SEGMENT.startTangent + 1)).toBeCloseTo(1, 6);
    expect(segment(out, 0, TRAIL_SEGMENT.anchor)).toBe(0);
  });

  it('forgets its positions when its node is switched off', () => {
    const sim = new TrailRendererSimulation(trail());
    sweep(sim, 1);
    sim.step(1.1, at(1.1), false);
    sim.write(1.1, undefined);
    expect(sim.count).toBe(0);
  });

  it('subdivides curved trails via SmoothPointModule cubic Bezier smoothing', () => {
    const sim = new TrailRendererSimulation(
      trail({ smoothBezierRange: 0.5, smoothIntervalLevel: 2, smoothIntervalMaxCount: 4 }),
    );
    // 3 non-collinear points -> 2 raw segments, each split up to 4 subsegments
    sim.step(0, mat4.fromTranslation(mat4.create(), [0, 0, 0]), true);
    sim.step(0.1, mat4.fromTranslation(mat4.create(), [1, 1, 0]), true);
    sim.step(0.2, mat4.fromTranslation(mat4.create(), [2, 0, 0]), true);
    sim.write(0.2, undefined);
    expect(sim.count).toBe(8);
  });

  it('renders static polyline from VFXTrailPointsTool', () => {
    const sim = new TrailRendererSimulation(
      trail({
        staticPoints: {
          useWorldSpace: true,
          centerOffset: [0, 0, 0],
          points: [
            [0, 0, 0],
            [1, 0, 0],
            [2, 0, 1],
          ],
          isErosionLine: false,
        },
      }),
    );
    sim.step(0.1, IDENTITY, true);
    sim.write(0.1, IDENTITY);
    expect(sim.count).toBe(2);
  });

  it('preserves centerOffset.y and computes non-degenerate bladeDir for vertical static polylines', () => {
    const sim = new TrailRendererSimulation(
      trail({
        staticPoints: {
          useWorldSpace: true,
          centerOffset: [0, 3, 0],
          points: [
            [0, 0, 0],
            [0, 2, 0],
          ],
          isErosionLine: false,
        },
      }),
    );
    sim.step(0.1, IDENTITY, true);
    const out = sim.write(0.1, IDENTITY);
    expect(sim.count).toBe(1);
    expect(segment(out, 0, TRAIL_SEGMENT.end + 1)).toBeCloseTo(5, 5);
    const sx = segment(out, 0, TRAIL_SEGMENT.startTangent);
    const sy = segment(out, 0, TRAIL_SEGMENT.startTangent + 1);
    const sz = segment(out, 0, TRAIL_SEGMENT.startTangent + 2);
    // Tangent along +Y; side vector must be unit length and orthogonal to tangent
    expect(Math.hypot(sx, sy, sz)).toBeCloseTo(1, 5);
    expect(sy).toBeCloseTo(0, 5);
  });
});

describe('trail renderer in an effect', () => {
  it('draws a trail-only effect and holds it until it stops and fades out', () => {
    const fx = { ...effect(), trailRenderers: [trail()] };
    fx.logic = { duration: 1, loop: true, delay: 0, fadeOut: 0.5 };
    const sim = simulate(fx);
    sim.advance(0.5, IDENTITY, undefined);
    expect(sim.finished(undefined)).toBe(false);
    sim.advance(1, IDENTITY, 0.8);
    expect(sim.finished(0.8)).toBe(false);
    sim.advance(1.4, IDENTITY, 0.8);
    expect(sim.finished(0.8)).toBe(true);
    expect(sim.batches.some((batch) => batch.mode === 'trail')).toBe(true);
  });
});
