import { describe, expect, it, vi } from 'vitest';
import { noScreenEffects } from '../../../../frame/types';
import { unityGammaToLinear } from '../../../../math/color';
import { TonemapPass } from '../TonemapPass';

function runTonemapPack(configure: (effects: ReturnType<typeof noScreenEffects>) => void): Float32Array {
  let uploaded: Float32Array | undefined;
  const dummyView = {} as unknown as GPUTextureView;
  const dummyTex = { width: 1920, height: 1080, createView: vi.fn(() => dummyView) } as unknown as GPUTexture;
  const pass = new TonemapPass('bgra8unorm', {
    getInputTexture: () => dummyTex,
    getBloomView: () => dummyView,
    getOutputView: () => dummyView,
  });

  const renderPass = {
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    draw: vi.fn(),
    end: vi.fn(),
  };
  const fakeDevice = {
    createShaderModule: vi.fn(() => ({})),
    createSampler: vi.fn(() => ({})),
    createBindGroupLayout: vi.fn(() => ({})),
    createPipelineLayout: vi.fn(() => ({})),
    createRenderPipeline: vi.fn(() => ({})),
    createBuffer: vi.fn(() => ({})),
    createBindGroup: vi.fn(() => ({})),
    queue: {
      writeBuffer: vi.fn((_buf: unknown, _offset: number, data: ArrayBufferView) => {
        uploaded = new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4).slice();
      }),
    },
  };
  for (const [k, v] of Object.entries({
    device: fakeDevice,
    textureManager: {
      getView: vi.fn(() => dummyView),
      viewOf: vi.fn(() => dummyView),
      getUnitySampler: vi.fn(() => ({})),
    },
    materialBinder: { resolveTexture: vi.fn(() => dummyTex) },
    gpuPassTimer: { timestampWrites: vi.fn(() => undefined) },
  })) {
    Object.defineProperty(pass, k, { value: v, configurable: true, writable: true });
  }

  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
  vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
  try {
    const effects = noScreenEffects();
    configure(effects);
    const encoder = { beginRenderPass: vi.fn(() => renderPass) } as unknown as GPUCommandEncoder;
    pass.execute(encoder, effects, undefined, 0);
  } finally {
    vi.unstubAllGlobals();
  }
  if (!uploaded) throw new Error('Expected TonemapPass to upload settings buffer');
  return uploaded;
}

describe('TonemapPass unityGammaToLinear packing', () => {
  it('converts Unity gamma adj.color, bloom.tint, and blended vignette colors to linear', () => {
    const out = runTonemapPack((effects) => {
      effects.colorAdjustments = {
        active: true,
        priority: 10,
        postExposure: 0,
        contrast: 0,
        color: [0.5, 0.25, 0.75],
        saturation: 0,
      } as never;
      effects.bloom = {
        active: true,
        threshold: 0.9,
        intensity: 1.0,
        scatter: 0.7,
        tint: [0.5, 1.0, 0.25],
      };
      effects.vignette = {
        intensity: 0.5,
        color: [0.5, 0.25, 0.0],
        smoothness: 0.2,
        rounded: false,
        useIntensityWeightedBlend: true,
        volumeIntensity: 0.5,
        volumeColor: [0.0, 0.5, 0.75],
        volumeSmoothness: 0.4,
        volumeRounded: false,
      };
    });

    // colorFilter[0..2] = identity * unityGammaToLinear(adj.color)
    expect(out[4]).toBeCloseTo(unityGammaToLinear(0.5), 5);
    expect(out[5]).toBeCloseTo(unityGammaToLinear(0.25), 5);
    expect(out[6]).toBeCloseTo(unityGammaToLinear(0.75), 5);

    // bloom tint normalized by linear luma after unityGammaToLinear
    const lr = unityGammaToLinear(0.5);
    const lg = unityGammaToLinear(1.0);
    const lb = unityGammaToLinear(0.25);
    const luma = lr * 0.2126729 + lg * 0.7151522 + lb * 0.072175004;
    expect(out[16]).toBeCloseTo(lr / luma, 5);
    expect(out[17]).toBeCloseTo(lg / luma, 5);
    expect(out[18]).toBeCloseTo(lb / luma, 5);

    // blended vignette: equal weights 0.5 in linear space after unityGammaToLinear
    expect(out[28]).toBeCloseTo(0.5 * unityGammaToLinear(0.5), 5);
    expect(out[29]).toBeCloseTo(0.5 * unityGammaToLinear(0.25) + 0.5 * unityGammaToLinear(0.5), 5);
    expect(out[30]).toBeCloseTo(0.5 * unityGammaToLinear(0.75), 5);
  });
});
