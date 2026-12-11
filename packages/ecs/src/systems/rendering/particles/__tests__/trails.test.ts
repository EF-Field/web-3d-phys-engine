import type { VfxParticleSystem, VfxTrails } from '@renderer/assets/vfx/types';
import { PARTICLE_INSTANCE_FLOATS, TRAIL_SEGMENT } from '@renderer/frame/types';
import { mat4 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { effect, run, simulate, system } from './fixtures';

const constant = (value: number) => ({ kind: 'const' as const, value });

function trails(overrides: Partial<VfxTrails> = {}): VfxTrails {
  return {
    mode: 'particles',
    ratio: 1,
    lifetime: constant(1),
    minVertexDistance: 0,
    textureMode: 'stretch',
    ribbonCount: 1,
    worldSpace: false,
    dieWithParticles: true,
    sizeAffectsWidth: true,
    sizeAffectsLifetime: false,
    inheritParticleColor: false,
    colorOverLifetime: { kind: 'color', color: [1, 1, 1, 1] },
    widthOverTrail: constant(0.5),
    colorOverTrail: { kind: 'color', color: [1, 0, 0, 1] },
    splitSubEmitterRibbons: false,
    attachRibbonsToTransform: false,
    ...overrides,
  };
}

// One particle per burst at the origin, moving along +x at 1 unit/s
function mover(trail: VfxTrails, overrides: Partial<VfxParticleSystem> = {}): VfxParticleSystem {
  const base = system();
  return system({
    emission: {
      rateOverTime: constant(0),
      rateOverDistance: constant(0),
      bursts: [{ time: 0, count: constant(1), cycles: 1, interval: 0.1, probability: 1 }],
    },
    velocityOverLifetime: {
      linear: { x: constant(1), y: constant(0), z: constant(0) },
      space: 'local',
    },
    trails: trail,
    renderer: { ...base.renderer, trailMaterial: 'fx' },
    ...overrides,
  });
}

function segments(sim: ReturnType<typeof simulate>) {
  const batch = sim.batches.find((b) => b.mode === 'trail')!;
  const read = (k: number, field: number, n = 1) => {
    const o = k * PARTICLE_INSTANCE_FLOATS + field;
    return n === 1 ? batch.instances[o] : Array.from(batch.instances.subarray(o, o + n));
  };
  return { count: batch.count, read };
}

describe('trails', () => {
  it('draws a trail batch only when the renderer has a trail material', () => {
    const base = system();
    const fx = effect(mover(trails(), { renderer: { ...base.renderer, trailMaterial: null } }));
    expect(simulate(fx).batches.map((b) => b.mode)).toEqual(['billboard']);
    expect(simulate(effect(mover(trails()))).batches.map((b) => b.mode)).toEqual([
      'billboard',
      'trail',
    ]);
  });

  it('runs a particle trail from the particle back along the path it laid', () => {
    const sim = run(simulate(effect(mover(trails()))), 1, 60);
    const { count, read } = segments(sim);
    expect(count).toBeGreaterThan(10);
    // Head first: the particle (it starts moving the step after its birth), at u 0, with the
    // width over the trail times the size
    expect(read(0, TRAIL_SEGMENT.start, 3)).toEqual([
      expect.closeTo(1 - 1 / 60, 4),
      expect.closeTo(0, 5),
      expect.closeTo(0, 5),
    ]);
    expect(read(0, TRAIL_SEGMENT.startU)).toBe(0);
    expect(read(0, TRAIL_SEGMENT.width)).toBeCloseTo(0.5, 5);
    expect(read(0, TRAIL_SEGMENT.startColor, 4)).toEqual([1, 0, 0, 1]);
    // Consecutive segments share their point and its tangent
    expect(read(0, TRAIL_SEGMENT.end, 3)).toEqual(read(1, TRAIL_SEGMENT.start, 3));
    expect(read(0, TRAIL_SEGMENT.endTangent, 3)).toEqual(read(1, TRAIL_SEGMENT.startTangent, 3));
    expect(read(0, TRAIL_SEGMENT.startTangent, 3)[0]).toBeCloseTo(-1, 5);
    // The tail: the first point laid, where the particle was born, at u 1 (stretch)
    expect(read(count - 1, TRAIL_SEGMENT.end)).toBeCloseTo(0, 5);
    expect(read(count - 1, TRAIL_SEGMENT.endU)).toBeCloseTo(1, 5);
  });

  it('drops the points that outlived their share of the particle lifetime', () => {
    // 0.04 of a 5 s lifetime: points live 0.2 s
    const sim = run(simulate(effect(mover(trails({ lifetime: constant(0.04) })))), 1, 60);
    const { count, read } = segments(sim);
    expect(read(count - 1, TRAIL_SEGMENT.end)).toBeGreaterThan(0.78);
    expect(read(count - 1, TRAIL_SEGMENT.end)).toBeLessThan(0.82);
  });

  it('keeps the points the minimum vertex distance apart', () => {
    const sim = run(simulate(effect(mover(trails({ minVertexDistance: 0.25 })))), 1, 60);
    // The particle, then the points laid at 0, 0.25, 0.5, 0.75
    expect(segments(sim).count).toBe(4);
  });

  it('textures a tiled trail by distance', () => {
    const sim = run(simulate(effect(mover(trails({ textureMode: 'tile' })))), 1, 60);
    const { count, read } = segments(sim);
    // width = 0.5, distance = 1 - 1/60 -> U = distance / width
    expect(read(count - 1, TRAIL_SEGMENT.endU)).toBeCloseTo((1 - 1 / 60) / 0.5, 3);
  });

  it('lets a trail outlive its particle only when it does not die with it', () => {
    const short = { startLifetime: constant(0.5) };
    const dying = run(simulate(effect(mover(trails(), short))), 0.6, 60);
    expect(segments(dying).count).toBe(0);
    const lasting = run(
      simulate(effect(mover(trails({ dieWithParticles: false }), short))),
      0.6,
      60,
    );
    expect(lasting.systems[0].simulation.count).toBe(0);
    expect(segments(lasting).count).toBeGreaterThan(10);
    // Its points still expire (0.5 s each), and the system finishes after them
    run(lasting, 1.2, 60);
    expect(segments(lasting).count).toBe(0);
    expect(lasting.finished(undefined)).toBe(true);
  });

  it('lays a local system’s world-space trail where the system was', () => {
    const fx = effect(mover(trails({ worldSpace: true })));
    const sim = simulate(fx);
    run(sim, 0.5, 60);
    // The system jumps 10 units up: the particle goes with it, its laid points do not
    run(sim, 0.5 + 1 / 60, 60, mat4.fromTranslation(mat4.create(), [0, 10, 0]));
    const { count, read } = segments(sim);
    expect(read(0, TRAIL_SEGMENT.start + 1)).toBeCloseTo(10, 4);
    expect(read(count - 1, TRAIL_SEGMENT.end + 1)).toBeLessThan(10);
  });

  it('runs a ribbon through the live particles from the youngest, at the transform', () => {
    const fx = effect(
      mover(trails({ mode: 'ribbon', attachRibbonsToTransform: true }), {
        emission: { rateOverTime: constant(10), rateOverDistance: constant(0), bursts: [] },
        duration: 5,
      }),
    );
    const sim = run(simulate(fx), 0.55, 60, mat4.fromTranslation(mat4.create(), [0, 0, 3]));
    const live = sim.systems[0].simulation.count;
    const { count, read } = segments(sim);
    // The transform, then every particle
    expect(count).toBe(live);
    expect(read(0, TRAIL_SEGMENT.start, 3)).toEqual([0, 0, 3]);
    const ends = Array.from({ length: count }, (_, k) => read(k, TRAIL_SEGMENT.end) as number);
    expect(ends).toEqual([...ends].sort((a, b) => a - b));
    expect(read(count - 1, TRAIL_SEGMENT.endU)).toBeCloseTo(1, 5);
  });
});
