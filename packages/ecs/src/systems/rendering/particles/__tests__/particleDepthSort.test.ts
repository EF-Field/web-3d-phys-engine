import { PARTICLE_INSTANCE_FLOATS } from '@renderer/frame/types';
import { mat4, vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { ParticleSystemSimulation } from '../ParticleSystemSimulation';
import { system } from './fixtures';

const IDENTITY = mat4.create();

describe('ParticleSystemSimulation view-Z ByDepth sorting', () => {
  it('sorts along cameraForward when provided so off-axis particles order by depth, not Euclidean distance', () => {
    // Camera at (0, 0, 0) looking down +Z (cameraForward = [0, 0, 1]).
    // Particle A emitted into (0, 0, 10): radial distance = 10, view-Z = 10.
    // Particle B emitted into (20, 0, 5): radial distance = sqrt(425) ≈ 20.6 > 10, view-Z = 5 < 10.
    // Back-to-front by view-Z must draw A (view-Z 10) BEFORE B (view-Z 5), whereas Euclidean distance would invert them.
    const sim = new ParticleSystemSimulation(
      system({
        startLifetime: { kind: 'const', value: 10 },
        emission: {
          rateOverTime: { kind: 'const', value: 0 },
          rateOverDistance: { kind: 'const', value: 0 },
          bursts: [
            { time: 0, count: { kind: 'const', value: 2 }, cycles: 1, interval: 0.1, probability: 1 },
          ],
        },
        renderer: { ...system().renderer, sortMode: 'distance' },
      }),
      1,
      [1, 1, 1],
      undefined,
    );

    sim.step(0.1, { previous: IDENTITY, current: IDENTITY, emitting: true });
    expect(sim.count).toBe(2);

    // Override emitted positions directly to construct the off-axis test geometry deterministically
    const pos = (sim as unknown as { position: Float32Array }).position;
    // particle 0 -> (0, 0, 10)
    pos[0] = 0;
    pos[1] = 0;
    pos[2] = 10;
    // particle 1 -> (20, 0, 5)
    pos[3] = 20;
    pos[4] = 0;
    pos[5] = 5;

    const camera = vec3.fromValues(0, 0, 0);

    // Without cameraForward: Euclidean fallback sorts particle 1 (d²=425) before particle 0 (d²=100)
    const radial = sim.write({ matrix: IDENTITY, remainder: 0, camera });
    expect(radial[0]).toBe(20);
    expect(radial[PARTICLE_INSTANCE_FLOATS]).toBe(0);

    // With cameraForward = [0, 0, 1]: view-Z sorts particle 0 (z=10) before particle 1 (z=5)
    const viewZ = sim.write({
      matrix: IDENTITY,
      remainder: 0,
      camera,
      cameraForward: vec3.fromValues(0, 0, 1),
    });
    expect(viewZ[0]).toBe(0);
    expect(viewZ[2]).toBe(10);
    expect(viewZ[PARTICLE_INSTANCE_FLOATS]).toBe(20);
    expect(viewZ[PARTICLE_INSTANCE_FLOATS + 2]).toBe(5);
  });
});
