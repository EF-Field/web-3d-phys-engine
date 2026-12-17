import { PARTICLE_INSTANCE, PARTICLE_INSTANCE_FLOATS } from '@renderer/frame/types';
import { mat4, vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import type { VfxShape } from '@renderer/assets/vfx/types';
import { counts, effect, IDENTITY, run, simulate, system } from './fixtures';
import type { EmitterPoses } from '../ParticleEffectSimulation';

const burst = (count: number, time = 0, extra = {}) => ({
  rateOverTime: { kind: 'const' as const, value: 0 },
  rateOverDistance: { kind: 'const' as const, value: 0 },
  bursts: [
    {
      time,
      count: { kind: 'const' as const, value: count },
      cycles: 1,
      interval: 0.1,
      probability: 1,
      ...extra,
    },
  ],
});

const sphere: VfxShape = {
  type: 'sphere',
  radius: 1,
  radiusThickness: 1,
  angle: 0,
  arc: Math.PI * 2,
  arcMode: 'random',
  length: 1,
  donutRadius: 0.2,
  boxThickness: [0, 0, 0],
  position: [0, 0, 0],
  rotation: [0, 0, 0, 1],
  scale: [1, 1, 1],
  alignToDirection: false,
  randomDirection: 0,
  sphericalDirection: 0,
  randomPosition: 0,
  meshEmitFrom: 'vertex',
};

// A busy system: random lifetimes and speeds, rate + bursts, gravity, noise, a sphere shape
const busy = system({
  looping: true,
  duration: 2,
  startLifetime: { kind: 'randomConst', min: 0.5, max: 1.5 },
  startSpeed: { kind: 'randomConst', min: 1, max: 3 },
  gravityModifier: { kind: 'const', value: 0.3 },
  shape: sphere,
  emission: {
    rateOverTime: { kind: 'const', value: 40 },
    rateOverDistance: { kind: 'const', value: 0 },
    bursts: [
      {
        time: 0.5,
        count: { kind: 'randomConst', min: 5, max: 15 },
        cycles: 2,
        interval: 0.25,
        probability: 0.8,
      },
    ],
  },
  noise: {
    separateAxes: false,
    strength: { separate: false, x: { kind: 'const', value: 1 } },
    frequency: 0.5,
    scrollSpeed: { kind: 'const', value: 0.2 },
    damping: true,
    octaves: 2,
    octaveMultiplier: 0.5,
    octaveScale: 2,
    positionAmount: { kind: 'const', value: 1 },
    rotationAmount: { kind: 'const', value: 0 },
    sizeAmount: { kind: 'const', value: 0 },
  },
});

function instances(sim: ReturnType<typeof simulate>): number[] {
  return Array.from(sim.batches[0].instances);
}

describe('emission', () => {
  it('fires a burst after the start delay', () => {
    const sim = simulate(
      effect(system({ startDelay: { kind: 'const', value: 1 }, emission: burst(10) })),
    );
    run(sim, 0.9, 60);
    expect(counts(sim)).toEqual([0]);
    run(sim, 1.05, 60);
    expect(counts(sim)).toEqual([10]);
    expect(sim.batches[0].count).toBe(10);
    expect(sim.batches[0].instances.length).toBe(10 * PARTICLE_INSTANCE_FLOATS);
  });

  it('repeats burst cycles at their interval', () => {
    const sim = simulate(
      effect(system({ emission: burst(3, 0.2, { cycles: 3, interval: 0.25 }) })),
    );
    run(sim, 0.22, 60);
    expect(counts(sim)).toEqual([3]);
    run(sim, 0.47, 60);
    expect(counts(sim)).toEqual([6]);
    run(sim, 0.9, 60);
    expect(counts(sim)).toEqual([9]);
  });

  it('emits rate over time at the rate', () => {
    const sim = simulate(
      effect(
        system({
          duration: 5,
          emission: { ...burst(0), rateOverTime: { kind: 'const', value: 30 } },
        }),
      ),
    );
    run(sim, 1, 60);
    expect(counts(sim)[0]).toBe(30);
  });

  it('kills particles at the end of their lifetime', () => {
    const sim = simulate(
      effect(system({ startLifetime: { kind: 'const', value: 0.5 }, emission: burst(10) })),
    );
    run(sim, 0.45, 60);
    expect(counts(sim)).toEqual([10]);
    run(sim, 0.55, 60);
    expect(counts(sim)).toEqual([0]);
  });

  it('ends a one-shot system and keeps a looping one going', () => {
    const rate = { ...burst(0), rateOverTime: { kind: 'const' as const, value: 10 } };
    const life = { kind: 'const' as const, value: 0.25 };
    const once = simulate(effect(system({ emission: rate, startLifetime: life })));
    const loop = simulate(effect(system({ emission: rate, startLifetime: life, looping: true })));
    run(once, 3, 60);
    run(loop, 3, 60);
    expect(counts(once)).toEqual([0]);
    expect(once.finished(undefined)).toBe(true);
    expect(counts(loop)[0]).toBeGreaterThanOrEqual(2);
    expect(loop.finished(undefined)).toBe(false);
    // Told to stop emitting, the looping system runs out
    loop.advance(3.5, IDENTITY, 3);
    expect(loop.finished(3)).toBe(true);
  });

  it('re-fires bursts every loop', () => {
    const sim = simulate(
      effect(
        system({ looping: true, startLifetime: { kind: 'const', value: 0.5 }, emission: burst(4) }),
      ),
    );
    run(sim, 0.1, 60);
    expect(counts(sim)).toEqual([4]);
    run(sim, 0.7, 60);
    expect(counts(sim)).toEqual([0]);
    run(sim, 1.1, 60);
    expect(counts(sim)).toEqual([4]);
  });
});

describe('determinism', () => {
  it('produces identical instances from the same seed', () => {
    const a = run(simulate(effect(busy)), 1.7, 60);
    const b = run(simulate(effect(busy)), 1.7, 60);
    expect(a.batches[0].count).toBeGreaterThan(10);
    expect(instances(a)).toEqual(instances(b));
  });

  it('differs with another seed', () => {
    const a = run(simulate(effect(busy)), 1.7, 60);
    const b = run(simulate(effect({ ...busy, seed: 99 })), 1.7, 60);
    expect(instances(a)).not.toEqual(instances(b));
  });

  it('re-simulates a rewind to the same state as a fresh run', () => {
    const rewound = simulate(effect(busy));
    run(rewound, 2, 60);
    rewound.advance(0.5, IDENTITY, undefined);
    rewound.write(undefined);
    const fresh = run(simulate(effect(busy)), 0.5, 60);
    expect(rewound.batches[0].count).toBeGreaterThan(0);
    expect(instances(rewound)).toEqual(instances(fresh));
  });

  it('places the emitter at each step from its pose source, however the time is reached', () => {
    const moving = { ...busy, simulationSpace: 'world' as const };
    const path: EmitterPoses = {
      rootAt: (time, out) => mat4.fromTranslation(out, [time, 0, Math.sin(time * 3)]),
    };
    // The root this frame draws at, wherever the live pose happens to stand
    const elsewhere = mat4.fromTranslation(mat4.create(), [50, 0, 0]);
    const live = simulate(effect(moving));
    for (let i = 0; i <= 30; i++) live.advance(i / 60, elsewhere, undefined, path);
    live.write(undefined);
    // One jump, as after a seek or a late load
    const jumped = simulate(effect(moving));
    jumped.advance(0.5, elsewhere, undefined, path);
    jumped.write(undefined);
    // Played further, then scrubbed back
    const rewound = simulate(effect(moving));
    rewound.advance(2, elsewhere, undefined, path);
    rewound.advance(0.5, elsewhere, undefined, path);
    rewound.write(undefined);

    expect(live.batches[0].count).toBeGreaterThan(5);
    const expected = instances(live);
    for (const other of [jumped, rewound]) {
      const actual = instances(other);
      expect(actual.length).toBe(expected.length);
      for (let i = 0; i < actual.length; i++) expect(actual[i]).toBeCloseTo(expected[i], 4);
    }
    // Born along the path, not collapsed onto where the emitter stands at the jump
    const batch = jumped.batches[0];
    const xs = Array.from(
      { length: batch.count },
      (_, i) => batch.instances[i * PARTICLE_INSTANCE_FLOATS + PARTICLE_INSTANCE.position],
    );
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(0.3);
  });

  it('reaches the same state at 30 and 144 Hz', () => {
    const slow = run(simulate(effect(busy)), 1.5, 30);
    const fast = run(simulate(effect(busy)), 1.5, 144);
    expect(slow.batches[0].count).toBe(fast.batches[0].count);
    const a = instances(slow);
    const b = instances(fast);
    for (let i = 0; i < a.length; i++) expect(a[i]).toBeCloseTo(b[i], 4);
  });
});

describe('simulation space', () => {
  it('carries local particles with the emitter and leaves world particles behind', () => {
    const still = { ...burst(1), bursts: [{ ...burst(1).bursts[0] }] };
    const fx = effect(
      system({ simulationSpace: 'local', emission: still }),
      system({ simulationSpace: 'world', emission: still }),
    );
    const sim = simulate(fx);
    const root = mat4.create();
    for (let i = 0; i <= 120; i++) {
      // The emitter moves +x at 1 m/s
      mat4.fromTranslation(root, [i / 60, 0, 0]);
      sim.advance(i / 60, root, undefined);
    }
    sim.write(undefined);
    const x = (b: number) => sim.batches[b].instances[PARTICLE_INSTANCE.position];
    expect(x(0)).toBeCloseTo(2, 4);
    expect(x(1)).toBeCloseTo(0, 4);
    expect(sim.batches[0].center[0]).toBeCloseTo(2, 4);
  });

  it('emits world particles along the emitter path', () => {
    const fx = effect(
      system({
        simulationSpace: 'world',
        duration: 5,
        emission: { ...burst(0), rateOverTime: { kind: 'const', value: 60 } },
      }),
    );
    const sim = simulate(fx);
    const root = mat4.create();
    for (let i = 0; i <= 60; i++) {
      mat4.fromTranslation(root, [i / 60, 0, 0]);
      sim.advance(i / 60, root, undefined);
    }
    sim.write(undefined);
    const batch = sim.batches[0];
    const xs = Array.from(
      { length: batch.count },
      (_, i) => batch.instances[i * PARTICLE_INSTANCE_FLOATS],
    );
    expect(Math.min(...xs)).toBeLessThan(0.05);
    expect(Math.max(...xs)).toBeGreaterThan(0.95);
  });
});

describe('instance output', () => {
  const ramp01 = Array.from({ length: 64 }, (_, i) => i / 63);
  const fadeOut = Array.from({ length: 64 * 4 }, (_, i) =>
    i % 4 === 3 ? 1 - Math.floor(i / 4) / 63 : 1,
  );

  it('evaluates the over-lifetime modules at the particle age', () => {
    const sim = simulate(
      effect(
        system({
          startLifetime: { kind: 'const', value: 2 },
          startSize: { separate: false, x: { kind: 'const', value: 2 } },
          startColor: { kind: 'color', color: [1, 0.5, 0.25, 1] },
          emission: burst(1),
          colorOverLifetime: { kind: 'gradient', samples: fadeOut },
          sizeOverLifetime: { separate: false, x: { kind: 'curve', samples: ramp01, scale: 1 } },
          textureSheet: {
            tilesX: 4,
            tilesY: 2,
            mode: 'wholeSheet',
            rowMode: 'custom',
            row: 0,
            frameOverTime: { kind: 'curve', samples: ramp01, scale: 1 },
            startFrame: { kind: 'const', value: 0 },
            cycles: 1,
          },
          customData: {
            custom1: {
              mode: 'vector',
              components: [
                { kind: 'const', value: 7 },
                { kind: 'curve', samples: ramp01, scale: 10 },
              ],
            },
          },
        }),
      ),
    );
    run(sim, 1, 60);
    const batch = sim.batches[0];
    const I = PARTICLE_INSTANCE;
    const v = batch.instances;
    expect(batch.sheetTiles).toEqual([4, 2]);
    expect(v[I.agePercent]).toBeCloseTo(0.5, 4);
    expect(v[I.size]).toBeCloseTo(1, 3);
    expect(v[I.color]).toBeCloseTo(1, 5);
    expect(v[I.color + 1]).toBeCloseTo(0.5, 5);
    expect(v[I.color + 3]).toBeCloseTo(0.5, 3);
    expect(v[I.frame]).toBeCloseTo(4, 2);
    expect(v[I.custom1]).toBe(7);
    expect(v[I.custom1 + 1]).toBeCloseTo(5, 3);
    expect(v[I.custom1 + 2]).toBe(0);
    expect(v[I.random]).toBeGreaterThanOrEqual(0);
    expect(v[I.random]).toBeLessThan(1);
  });

  it('applies gravity and draws back to front by distance', () => {
    const sim = simulate(
      effect(
        system({
          gravityModifier: { kind: 'const', value: 1 },
          startSpeed: { kind: 'randomConst', min: 0, max: 5 },
          shape: sphere,
          renderer: { ...system().renderer, sortMode: 'distance' },
          emission: burst(20),
        }),
      ),
    );
    run(sim, 1, 60);
    sim.write(vec3.fromValues(0, 0, 10));
    const batch = sim.batches[0];
    const v = batch.instances;
    let previous = Infinity;
    let meanY = 0;
    for (let i = 0; i < batch.count; i++) {
      const o = i * PARTICLE_INSTANCE_FLOATS;
      const d = Math.hypot(v[o], v[o + 1], v[o + 2] - 10);
      expect(d).toBeLessThanOrEqual(previous + 1e-5);
      previous = d;
      meanY += v[o + 1] / batch.count;
    }
    // Free fall for one second, about a symmetric spray
    expect(meanY).toBeLessThan(-3);
    expect(meanY).toBeGreaterThan(-7);
  });

  it('applies gravity downwards on a turned and unevenly scaled node', () => {
    const fx = effect(system({ gravityModifier: { kind: 'const', value: 1 }, emission: burst(1) }));
    Object.assign(fx.nodes[0], { rotation: [-0.5, 0.5, 0.5, 0.5], scale: [3, 3, 0.1] });
    const sim = run(simulate(fx), 0.5, 60);
    const [x, y, z] = sim.batches[0].instances;
    expect(x).toBeCloseTo(0, 5);
    expect(y).toBeLessThan(-0.05);
    expect(z).toBeCloseTo(0, 5);
  });
});

describe('effect controller', () => {
  const withLogic = (
    logic: NonNullable<ReturnType<typeof effect>['logic']>,
    ...systems: Parameters<typeof effect>
  ) => ({
    ...effect(...systems),
    logic,
  });

  it('starts the systems after the controller delay', () => {
    const sim = simulate(
      withLogic(
        { duration: 5, loop: false, delay: 0.5, fadeOut: 0 },
        system({ emission: burst(6) }),
      ),
    );
    run(sim, 0.4, 60);
    expect(counts(sim)).toEqual([0]);
    expect(sim.batches[0].count).toBe(0);
    expect(sim.finished(undefined)).toBe(false);
    run(sim, 0.55, 60);
    expect(counts(sim)).toEqual([6]);
    expect(sim.time).toBeCloseTo(0.55, 5);
  });

  it('ends an effect that does not loop after delay + duration, particles alive or not', () => {
    const looping = system({
      looping: true,
      emission: { ...burst(0), rateOverTime: { kind: 'const', value: 10 } },
    });
    const sim = simulate(withLogic({ duration: 1, loop: false, delay: 0.5, fadeOut: 0 }, looping));
    run(sim, 0.45, 60);
    // Not on stage before its delay, its mesh renderers no more than its systems
    expect(sim.onStage).toBe(false);
    run(sim, 1.45, 60);
    expect(sim.onStage).toBe(true);
    expect(sim.ended).toBe(false);
    expect(sim.batches[0].count).toBeGreaterThan(0);
    run(sim, 1.55, 60);
    expect(sim.ended).toBe(true);
    expect(sim.onStage).toBe(false);
    expect(sim.finished(undefined)).toBe(true);
    expect(sim.batches[0].count).toBe(0);
    // A seek back before the end brings it back
    sim.advance(1, IDENTITY, undefined);
    sim.write(undefined);
    expect(sim.ended).toBe(false);
    expect(sim.batches[0].count).toBeGreaterThan(0);
  });

  it('keeps a looping controller going past its duration', () => {
    const looping = system({
      looping: true,
      emission: { ...burst(0), rateOverTime: { kind: 'const', value: 10 } },
    });
    const sim = simulate(withLogic({ duration: 1, loop: true, delay: 0, fadeOut: 0 }, looping));
    run(sim, 3, 60);
    expect(sim.ended).toBe(false);
    expect(sim.batches[0].count).toBeGreaterThan(0);
  });

  it('fades an auto-fading effect out after its duration, emission off, then ends it', () => {
    const looping = system({
      looping: true,
      startLifetime: { kind: 'const', value: 5 },
      emission: { ...burst(0), rateOverTime: { kind: 'const', value: 10 } },
    });
    const sim = simulate(
      withLogic(
        { duration: 1, loop: false, delay: 0, fadeOut: 1, autoFade: { fadeIn: 0, fadeOut: 1 } },
        looping,
      ),
    );
    run(sim, 0.99, 60);
    expect(sim.alpha).toBe(1);
    const atFadeStart = counts(sim)[0];
    run(sim, 1.5, 60);
    expect(sim.alpha).toBeCloseTo(0.5, 5);
    // Emission stopped when the fade began
    expect(counts(sim)[0]).toBeLessThanOrEqual(atFadeStart + 1);
    const color = PARTICLE_INSTANCE.color + 3;
    expect(sim.batches[0].instances[color]).toBeCloseTo(0.5, 5);
    run(sim, 2.05, 60);
    expect(sim.ended).toBe(true);
  });

  it('fades an auto-fading effect in from its start', () => {
    const sim = simulate(
      withLogic(
        { duration: 5, loop: false, delay: 0.5, fadeOut: 1, autoFade: { fadeIn: 1, fadeOut: 1 } },
        system({ emission: burst(1) }),
      ),
    );
    run(sim, 1, 60);
    expect(sim.alpha).toBeCloseTo(0.5, 5);
    run(sim, 2, 60);
    expect(sim.alpha).toBe(1);
  });

  it('takes the emitter pose at effect time, delay included', () => {
    const seen: number[] = [];
    const poses: EmitterPoses = { rootAt: (time, out) => (seen.push(time), mat4.identity(out)) };
    const sim = simulate(
      withLogic(
        { duration: 5, loop: false, delay: 0.5, fadeOut: 0 },
        system({ emission: burst(1) }),
      ),
    );
    sim.advance(0.5 + 2 / 60, IDENTITY, undefined, poses);
    expect(seen[0]).toBeCloseTo(0.5, 6);
    expect(seen[seen.length - 1]).toBeCloseTo(0.5 + 2 / 60, 6);
  });
});

describe('sub-emitters', () => {
  const rate = (value: number) => ({
    ...burst(0),
    rateOverTime: { kind: 'const' as const, value },
  });

  it('emits nothing from a sub-emitter on its own', () => {
    const fx = effect(
      system({
        emission: burst(0),
        subEmitters: [{ system: 1, type: 'birth', inherit: [], probability: 1 }],
      }),
      system({ emission: rate(30) }),
    );
    const sim = run(simulate(fx), 0.5, 60);
    expect(counts(sim)).toEqual([0, 0]);
  });

  it('runs a full death sub-emitter rider lifecycle (bursts and rateOverTime) where each parent died', () => {
    const fx = effect(
      system({
        simulationSpace: 'world',
        emission: burst(3),
        startLifetime: { kind: 'const', value: 0.5 },
        subEmitters: [{ system: 1, type: 'death', inherit: [], probability: 1 }],
      }),
      system({
        simulationSpace: 'world',
        emission: { ...burst(2), rateOverTime: { kind: 'const', value: 50 } },
      }),
    );
    const sim = simulate(fx);
    const root = mat4.fromTranslation(mat4.create(), [4, 0, 0]);
    run(sim, 0.4, 60, root);
    expect(counts(sim)).toEqual([3, 0]);
    const died = sim.batches[0].instances[PARTICLE_INSTANCE.position];
    run(sim, 0.6, 60, root);
    // 3 death riders × (burst 2 + 50/s over ~0.1s elapsed after parent death)
    expect(counts(sim)[0]).toBe(0);
    expect(counts(sim)[1]).toBe(21);
    expect(sim.batches[1].instances[PARTICLE_INSTANCE.position]).toBeCloseTo(died, 4);
  });

  it('runs a birth sub-emitter along its parent particle for the particle lifetime', () => {
    const fx = effect(
      system({
        simulationSpace: 'local',
        emission: burst(1),
        startLifetime: { kind: 'const', value: 1 },
        subEmitters: [{ system: 1, type: 'birth', inherit: [], probability: 1 }],
      }),
      system({ simulationSpace: 'world', looping: true, emission: rate(20) }),
    );
    const sim = simulate(fx);
    const root = mat4.create();
    // The emitter, and the local parent particle with it, moves +x at 1 m/s for 2 s
    for (let i = 0; i <= 120; i++) {
      mat4.fromTranslation(root, [i / 60, 0, 0]);
      sim.advance(i / 60, root, undefined);
    }
    sim.write(undefined);
    const [parent, children] = counts(sim);
    expect(parent).toBe(0);
    expect(children).toBeGreaterThanOrEqual(19);
    expect(children).toBeLessThanOrEqual(21);
    const batch = sim.batches[1];
    for (let i = 0; i < batch.count; i++) {
      const x = batch.instances[i * PARTICLE_INSTANCE_FLOATS + PARTICLE_INSTANCE.position];
      expect(x).toBeGreaterThanOrEqual(-1e-4);
      expect(x).toBeLessThanOrEqual(1 + 1e-4);
    }
  });

  it('hands a birth sub-emitter its parent particle as the inherit flags say', () => {
    const c = (value: number) => ({ kind: 'const' as const, value });
    const fx = effect(
      system({
        emission: burst(1),
        startLifetime: c(1),
        startSize: { separate: false, x: c(2) },
        startRotation: { separate: true, x: c(1), y: c(0.5), z: c(2) },
        startColor: { kind: 'color', color: [1, 0.5, 1, 0.5] },
        subEmitters: [
          {
            system: 1,
            type: 'birth',
            inherit: ['rotation', 'size', 'color', 'lifetime'],
            probability: 1,
          },
        ],
      }),
      system({
        emission: burst(1, 0.5),
        startLifetime: c(1),
        startSize: { separate: false, x: c(1.5) },
        startRotation: { separate: false, x: c(0.25) },
      }),
    );
    const sim = run(simulate(fx), 0.6, 60);
    expect(counts(sim)).toEqual([1, 1]);
    const child = sim.batches[1].instances;
    const I = PARTICLE_INSTANCE;
    // Rotation added, size and color multiplied
    expect(Array.from(child.subarray(I.rotation, I.rotation + 3))).toEqual([
      1,
      0.5,
      expect.closeTo(2.25, 5),
    ]);
    expect(child[I.size]).toBeCloseTo(3, 5);
    expect(child[I.color + 1]).toBeCloseTo(0.5, 5);
    expect(child[I.color + 3]).toBeCloseTo(0.5, 5);
    // Born halfway through its parent's life, it lives half its own lifetime
    run(sim, 0.95, 60);
    expect(counts(sim)[1]).toBe(1);
    run(sim, 1.05, 60);
    expect(counts(sim)[1]).toBe(0);
  });

  it('simulates the same at any frame rate', () => {
    const fx = effect(
      system({
        simulationSpace: 'world',
        looping: true,
        emission: rate(15),
        startLifetime: { kind: 'randomConst', min: 0.2, max: 0.6 },
        subEmitters: [
          { system: 1, type: 'birth', inherit: [], probability: 0.5 },
          { system: 2, type: 'death', inherit: [], probability: 1 },
        ],
      }),
      system({ simulationSpace: 'world', looping: true, emission: rate(10) }),
      system({
        simulationSpace: 'world',
        emission: burst(2),
        startLifetime: { kind: 'const', value: 0.3 },
      }),
    );
    const slow = run(simulate(fx), 2, 24);
    const fast = run(simulate(fx), 2, 144);
    expect(counts(slow)).toEqual(counts(fast));
    expect(counts(slow).every((n) => n > 0)).toBe(true);
  });

  it('keeps local/shape scaling, world-space physics, and trails invariant under worldUnitsPerMetre', () => {
    const c = (value: number) => ({ kind: 'const' as const, value });
    const fx = effect(
      system({
        scalingMode: 'local',
        simulationSpace: 'local',
        emission: burst(1),
        startLifetime: c(2),
        startSize: { separate: false, x: c(0.5) },
      }),
      system({
        scalingMode: 'shape',
        simulationSpace: 'world',
        emission: burst(1),
        startLifetime: c(2),
        startSpeed: c(2),
        gravityModifier: c(1),
        startSize: { separate: false, x: c(0.3) },
      }),
    );
    fx.nodes[0].scale = [2, 2, 2];

    const root1 = mat4.fromRotationTranslationScale(
      mat4.create(),
      [0, 0, 0, 1],
      [1, 2, 3],
      [1, 1, 1],
    );
    const root4 = mat4.fromRotationTranslationScale(
      mat4.create(),
      [0, 0, 0, 1],
      [4, 8, 12],
      [4, 4, 4],
    );

    const sim1 = simulate(fx);
    const sim4 = simulate(fx);
    for (let step = 1; step <= 30; step++) {
      const t = step / 60;
      sim1.advance(t, root1, undefined, undefined, 1);
      sim4.advance(t, root4, undefined, undefined, 4);
    }
    sim1.write(undefined);
    sim4.write(undefined);

    const I = PARTICLE_INSTANCE;
    for (const batchIdx of [0, 1]) {
      const a = sim1.batches[batchIdx].instances;
      const b = sim4.batches[batchIdx].instances;
      expect(sim4.batches[batchIdx].count).toBe(sim1.batches[batchIdx].count);
      for (let k = 0; k < 3; k++) {
        expect(b[I.position + k]).toBeCloseTo(a[I.position + k] * 4, 4);
        expect(b[I.size + k]).toBeCloseTo(a[I.size + k] * 4, 4);
        expect(b[I.velocity + k]).toBeCloseTo(a[I.velocity + k] * 4, 4);
        expect(sim4.batches[batchIdx].center[k]).toBeCloseTo(sim1.batches[batchIdx].center[k] * 4, 4);
      }
    }
  });

  it('holds the Start clip final frame when sequence loop/end clips have empty tracks', () => {
    const fx = effect();
    fx.nodes.push({
      name: 'heart',
      parent: 0,
      position: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
      active: true,
    });
    fx.logic = { duration: 1, loop: false, delay: 0, fadeOut: 0 };
    fx.animations = [
      {
        clip: '1A_start',
        rate: 1,
        frames: 2,
        loop: false,
        speed: 1,
        sequence: { id: 0, phase: 'start' },
        tracks: [{ node: 1, material: { floats: { _TintColorAlpha: [1, 0] } } }],
      },
      {
        clip: '2A_loop',
        rate: 1,
        frames: 2,
        loop: true,
        speed: 1,
        sequence: { id: 0, phase: 'loop' },
        tracks: [],
      },
      {
        clip: '3A_end',
        rate: 1,
        frames: 2,
        loop: false,
        speed: 1,
        sequence: { id: 0, phase: 'end' },
        tracks: [],
      },
    ];
    const sim = simulate(fx);
    sim.advance(2.5, IDENTITY, 1.0);
    const mat = sim.meshMaterialOverride(1, IDENTITY);
    expect(mat?.floats._TintColorAlpha).toBeCloseTo(0, 6);
    expect(sim.pose?.settled(2.5, 1.0)).toBe(true);
  });

  it('emits semantic alphaScale on meshMaterialOverride regardless of material family', () => {
    const fx = effect();
    fx.logic = {
      duration: 1,
      loop: false,
      delay: 0,
      fadeOut: 0.5,
      autoFade: { fadeIn: 0, fadeOut: 0.5 },
    };
    const sim = simulate(fx);
    sim.advance(1.25, IDENTITY, 1.0);
    const mat = sim.meshMaterialOverride(0, IDENTITY);
    expect(mat?.alphaScale).toBeCloseTo(0.5, 5);
  });
});

describe('scaling modes under a scaled host', () => {
  // A root four times the effect's own units, as a host's scale puts it
  const root = mat4.fromScaling(mat4.create(), [4, 4, 4]);
  const sizeOf = (scalingMode: 'hierarchy' | 'local' | 'shape', unit: number) => {
    const sim = simulate(effect(system({ scalingMode, emission: burst(1) })));
    sim.advance(0.1, root, undefined);
    sim.write(undefined, unit);
    return sim.batches[0].instances[PARTICLE_INSTANCE.size];
  };

  it("sizes 'local' and 'shape' particles by the host's unit, 'hierarchy' by the whole scale", () => {
    expect(sizeOf('hierarchy', 4)).toBeCloseTo(4, 5);
    expect(sizeOf('local', 4)).toBeCloseTo(4, 5);
    expect(sizeOf('shape', 4)).toBeCloseTo(4, 5);
    expect(sizeOf('local', 1)).toBeCloseTo(1, 5);
  });
});
