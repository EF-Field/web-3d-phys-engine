import { mat4 } from 'gl-matrix';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FrameData, PARTICLE_INSTANCE_FLOATS, ParticleBatch } from '../../../frame/types';
import { WebGPUMaterialDescriptor } from '../../../material/types';
import { globalContainer, ServiceTokens } from '../decorators/DIContainer';
import {
  BATCH_UNIFORM_FLOATS,
  packBatchUniforms,
  ParticleBufferManager,
} from '../ParticleBufferManager';

beforeAll(() => {
  Object.assign(globalThis, {
    GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
    GPUBufferUsage: { UNIFORM: 64, COPY_DST: 8, VERTEX: 32 },
  });
});

beforeEach(() => {
  globalContainer.clear();
});

afterEach(() => {
  globalContainer.clear();
});

function makeBatch(overrides: Partial<ParticleBatch> = {}): ParticleBatch {
  const material: WebGPUMaterialDescriptor = {
    materialType: 'normal',
    albedo: { r: 1, g: 1, b: 1, a: 1 },
    metallic: 0,
    roughness: 1,
    emissive: { r: 0, g: 0, b: 0, a: 1 },
    emissiveIntensity: 0,
    alphaMode: 'blend',
    blendMode: 'premultiplied',
    doubleSided: true,
  };
  return {
    batchKey: 'test_batch',
    entityId: 1,
    materialKey: 'mat_1',
    material,
    mode: 'stretched',
    alignment: 'view',
    pivot: [0, 0.5, 0],
    flip: [0, 1, 0],
    lengthScale: 2,
    velocityScale: 0.5,
    sheetTiles: [2, 4],
    vertexStreams: ['position', 'normal', 'color', 'uv'],
    count: 1,
    instances: new Float32Array(PARTICLE_INSTANCE_FLOATS),
    sortingOrder: 0,
    sortingFudge: 0,
    center: [0, 0, 0],
    worldMatrix: mat4.create(),
    ...overrides,
  };
}

function makeFrame(frameCount: number, deltaTime: number, camPos: [number, number, number]): FrameData {
  return {
    globalUniforms: {
      time: frameCount * deltaTime,
      deltaTime,
      frameCount,
      screenSize: [1280, 720],
      pixelRatio: 1,
    },
    scene: {
      camera: {
        position: camPos,
        viewMatrix: mat4.create(),
        projectionMatrix: mat4.create(),
        viewProjectionMatrix: mat4.create(),
        inverseViewMatrix: mat4.create(),
        inverseProjectionMatrix: mat4.create(),
        target: [0, 0, -1],
        forward: [0, 0, -1],
        up: [0, 1, 0],
        right: [1, 0, 0],
        aspect: 16 / 9,
        near: 0.1,
        far: 100,
      },
      lights: [],
      environment: { ambientColor: [1, 1, 1], ambientIntensity: 1 },
      colorAdjustment: { scale: [1, 1, 1], saturation: 1 },
      screenEffects: {},
    },
    renderables: [],
    particles: [],
    instances: [],
  } as unknown as FrameData;
}

describe('ParticleBufferManager', () => {
  it('packs neutral defaults and explicit 0.0 maxParticleSize distinctly', () => {
    const out = new Float32Array(BATCH_UNIFORM_FLOATS);
    packBatchUniforms(makeBatch(), out);
    expect(out[28]).toBe(0);
    expect(out[29]).toBe(1e6);
    expect(out[30]).toBe(0);
    expect(out[31]).toBe(0);
    expect(Array.from(out.subarray(32, 36))).toEqual([0, 0, 0, 0]);

    packBatchUniforms(
      makeBatch({
        minParticleSize: 0.05,
        maxParticleSize: 0,
        cameraVelocityScale: 0.75,
        hasOddFlip: true,
      }),
      out,
      [1, -2, 3],
    );
    expect(out[28]).toBeCloseTo(0.05);
    expect(out[29]).toBe(0);
    expect(out[30]).toBeCloseTo(0.75);
    // Bit 0 = explicit maxParticleSize present, bit 1 = hasOddFlip
    expect(out[31]).toBe(3);
    expect(Array.from(out.subarray(32, 36))).toEqual([1, -2, 3, 0]);
  });

  it('computes per-frame camera velocity once per frameCount for cameraVelocityScale', () => {
    const writes: Float32Array[] = [];
    const fakeUniformBuffer = {} as GPUBuffer;
    globalContainer.provideValue(ServiceTokens.WEBGPU_DEVICE, {
      queue: {
        writeBuffer: vi.fn((_buf, _offset, data: Float32Array) => {
          writes.push(new Float32Array(data));
        }),
      },
    } as unknown as GPUDevice);
    globalContainer.provideValue(ServiceTokens.BUFFER_MANAGER, {
      createCustomBuffer: vi.fn(() => fakeUniformBuffer),
    } as unknown as never);
    globalContainer.provideValue(ServiceTokens.BIND_GROUP_MANAGER, {
      getBindGroupLayout: vi.fn(() => ({})),
      createBindGroup: vi.fn(() => ({})),
    } as unknown as never);
    globalContainer.provideValue(ServiceTokens.MVP_UNIFORM_MANAGER, {
      updateWorldSpaceUniforms: vi.fn(() => ({})),
    } as unknown as never);
    const manager = new ParticleBufferManager();

    const batchA = makeBatch({ batchKey: 'a', cameraVelocityScale: 1 });
    const batchB = makeBatch({ batchKey: 'b', cameraVelocityScale: 1 });

    // Frame 0: no previous position -> camera velocity is 0
    manager.updateTransformBindGroup(batchA, makeFrame(0, 0.5, [10, 0, 0]));
    expect(Array.from(writes.at(-1)!.subarray(32, 35))).toEqual([0, 0, 0]);

    // Frame 1: moved +5 along X in 0.5s -> cameraVelocity = [10, 0, 0], shared by both batches
    manager.updateTransformBindGroup(batchA, makeFrame(1, 0.5, [15, 0, 0]));
    expect(Array.from(writes.at(-1)!.subarray(32, 35))).toEqual([10, 0, 0]);
    manager.updateTransformBindGroup(batchB, makeFrame(1, 0.5, [15, 0, 0]));
    expect(Array.from(writes.at(-1)!.subarray(32, 35))).toEqual([10, 0, 0]);

    // Frame 2 with zero deltaTime -> camera velocity resets to 0
    manager.updateTransformBindGroup(batchA, makeFrame(2, 0, [20, 0, 0]));
    expect(Array.from(writes.at(-1)!.subarray(32, 35))).toEqual([0, 0, 0]);
  });
});
