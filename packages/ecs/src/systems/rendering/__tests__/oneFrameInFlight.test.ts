import { WebGPURenderer } from '@renderer/webGPU/renderer/WebGPURenderer';
import { describe, expect, it, vi } from 'vitest';
import { WebGPURenderSystem } from '../WebGPURenderSystem';

vi.hoisted(() => {
  Object.assign(globalThis, {
    GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
    GPUBufferUsage: {},
    GPUTextureUsage: {},
    GPUMapMode: {},
    GPUColorWrite: {},
  });
});

// A renderer whose frames submit when the test says so
function pendingRenderer() {
  const frames: { deltaTime: number; submit: () => void }[] = [];
  let inFlight = false;
  return {
    frames,
    renderer: {
      get frameInFlight() {
        return inFlight;
      },
      render(deltaTime: number) {
        inFlight = true;
        return new Promise<void>((resolve) => {
          frames.push({
            deltaTime,
            submit: () => {
              inFlight = false;
              resolve();
            },
          });
        });
      },
    },
  };
}

// The system's update alone: what it gathers into a frame is not under test
function renderSystem(renderer: unknown): WebGPURenderSystem {
  const system = Object.create(WebGPURenderSystem.prototype) as WebGPURenderSystem;
  const none = () => [];
  Object.assign(system, {
    renderer,
    skippedTime: 0,
    world: { getEntitiesWithComponents: () => [] },
    updateGlobalUniforms() {},
    frameDataOf: () => ({}),
    generateRenderData: none,
    gatherParticles: none,
    gatherLights: none,
    sceneColorAdjustment: () => undefined,
    screenEffects: () => undefined,
    gatherCloth: none,
    gatherInstances: none,
    gatherFactories: none,
    gatherFields: none,
  });
  return system;
}

describe('one frame in flight', () => {
  it('starts no frame while the last is in flight, and gives the next the time it skipped', () => {
    const { frames, renderer } = pendingRenderer();
    const system = renderSystem(renderer);
    system.update(0.016);
    expect(frames.map(({ deltaTime }) => deltaTime)).toEqual([0.016]);
    // The frame stalls (a pipeline compile, a texture) over two ticks
    system.update(0.017);
    system.update(0.018);
    expect(frames).toHaveLength(1);
    frames[0].submit();
    system.update(0.015);
    expect(frames).toHaveLength(2);
    expect(frames[1].deltaTime).toBeCloseTo(0.017 + 0.018 + 0.015, 9);
    frames[1].submit();
    system.update(0.016);
    expect(frames[2].deltaTime).toBeCloseTo(0.016, 9);
  });

  it('refuses a frame while one is in flight', async () => {
    const renderer = Object.create(WebGPURenderer.prototype) as WebGPURenderer;
    Object.assign(renderer, { framePending: true });
    expect(renderer.frameInFlight).toBe(true);
    await expect(renderer.render(0.016, {} as never)).rejects.toThrow(/in flight/);
  });
});
