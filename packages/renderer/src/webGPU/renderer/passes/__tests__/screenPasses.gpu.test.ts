import { mat4 } from 'gl-matrix';
import { beforeAll, describe, expect, it } from 'vitest';
import { perspectiveProjection, SCENE_DEPTH_CLEAR } from '../../../../frame/sceneDepth';
import { type CameraData, type CameraFocus, noScreenEffects } from '../../../../frame/types';
import { ServiceTokens } from '../../../core/decorators';
import { HeadlessCompute } from '../../compute/HeadlessCompute';
import { DepthOfFieldPass } from '../DepthOfFieldPass';
import { ScreenCoverPass } from '../ScreenCoverPass';
import { TonemapPass } from '../TonemapPass';

const SIZE = 128;
// rgba16float: 8 bytes a pixel, 1024 a row, a multiple of the 256 a copy needs
const ROW = SIZE * 8;

let compute: HeadlessCompute;
let device: GPUDevice;

beforeAll(async () => {
  compute = await HeadlessCompute.create(() => []);
  device = compute.device;
});

async function submitAndRead(
  texture: GPUTexture,
  bytesPerRow: number,
  encode: (encoder: GPUCommandEncoder) => void,
): Promise<ArrayBuffer> {
  const buffer = device.createBuffer({
    size: bytesPerRow * texture.height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
  });
  device.pushErrorScope('validation');
  const encoder = device.createCommandEncoder();
  encode(encoder);
  encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, [
    texture.width,
    texture.height,
  ]);
  device.queue.submit([encoder.finish()]);
  expect(await device.popErrorScope()).toBeNull();
  return compute.read(buffer);
}

describe('ScreenCoverPass', () => {
  function screen() {
    const format = compute.service(ServiceTokens.WEBGPU_CONTEXT).getPreferredFormat();
    const texture = device.createTexture({
      size: [64, 32],
      format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    return { texture, pass: new ScreenCoverPass() };
  }

  const fill = (encoder: GPUCommandEncoder, texture: GPUTexture) =>
    encoder
      .beginRenderPass({
        colorAttachments: [
          {
            view: texture.createView(),
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: [0.2, 0.2, 0.2, 1],
          },
        ],
      })
      .end();

  it('fades what is shown evenly, to the very colour, and keeps the bars black', async () => {
    const { texture, pass } = screen();
    const at = async (fade: number, aspect?: number) => {
      const bytes = new Uint8Array(
        await submitAndRead(texture, 256, (encoder) => {
          fill(encoder, texture);
          pass.execute(encoder, { fade, color: [1, 1, 1], aspect }, texture);
        }),
      );
      return (x: number, y: number) => bytes[y * 256 + x * 4 + 1];
    };
    expect((await at(0))(5, 5)).toBe(51);
    expect((await at(0.5))(5, 5)).toBe(153);
    expect((await at(1))(5, 5)).toBe(255);
    const barred = await at(1, 4);
    expect([barred(5, 7), barred(5, 8), barred(5, 23), barred(5, 24)]).toEqual([0, 255, 255, 0]);
  });
});

describe('TonemapPass', () => {
  // Nothing drawn: the scene black, its depth as a frame begins with or with a surface all over
  async function shoot(depthValue: number, matte: boolean) {
    const target = (format: GPUTextureFormat, usage: number) =>
      device.createTexture({
        size: [64, 4],
        format,
        usage: usage | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
    const scene = target('rgba16float', 0);
    const bloom = target('rgba16float', 0);
    const depth = target('depth24plus-stencil8', 0);
    const output = target('rgba8unorm', GPUTextureUsage.COPY_SRC);
    const pass = new TonemapPass('rgba8unorm', {
      getInputTexture: () => scene,
      getDepthTexture: () => depth,
      getBloomView: () => bloom.createView(),
      getOutputView: () => output.createView(),
    });
    const data = await submitAndRead(output, 256, (encoder) => {
      encoder
        .beginRenderPass({
          colorAttachments: [],
          depthStencilAttachment: {
            view: depth.createView(),
            depthClearValue: depthValue,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
            stencilLoadOp: 'clear',
            stencilStoreOp: 'store',
          },
        })
        .end();
      pass.execute(encoder, noScreenEffects(), undefined, matte);
    });
    return [...new Uint8Array(data, 0, 4)];
  }

  it('covers a matte where something was drawn only, and everything else always', async () => {
    expect(await shoot(SCENE_DEPTH_CLEAR, true)).toEqual([0, 0, 0, 0]);
    expect(await shoot(0.5, true)).toEqual([0, 0, 0, 255]);
    expect((await shoot(SCENE_DEPTH_CLEAR, false))[3]).toBe(255);
  });
});

describe('DepthOfFieldPass', () => {
  const projection = perspectiveProjection(mat4.create(), 0.8, 1, 0.1, 1000);
  const depthOf = (distance: number) => (projection[10] * -distance + projection[14]) / distance;

  // A square in the middle (pixels 40..88) before a wall, each of one colour
  async function shoot(
    square: { distance: number; color: string },
    wall: { distance: number; color: string },
    focus?: CameraFocus,
  ) {
    const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    const color = device.createTexture({
      size: [SIZE, SIZE],
      format: 'rgba16float',
      usage: usage | GPUTextureUsage.COPY_SRC,
    });
    const depth = device.createTexture({
      size: [SIZE, SIZE],
      format: 'depth24plus-stencil8',
      usage,
    });
    const module = device.createShaderModule({
      code: /* wgsl */ `
        struct Out { @location(0) color: vec4f, @builtin(frag_depth) depth: f32 }
        @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
          return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, f32(i & 2u) * 2.0 - 1.0, 0.0, 1.0);
        }
        @fragment fn fs(@builtin(position) p: vec4f) -> Out {
          if (all(p.xy >= vec2f(40.0)) && all(p.xy < vec2f(88.0))) {
            return Out(vec4f(${square.color}, 1.0), ${depthOf(square.distance)});
          }
          return Out(vec4f(${wall.color}, 1.0), ${depthOf(wall.distance)});
        }`,
    });
    const draw = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module },
      fragment: { module, targets: [{ format: 'rgba16float' }] },
      depthStencil: {
        format: 'depth24plus-stencil8',
        depthWriteEnabled: true,
        depthCompare: 'always',
      },
    });
    const pass = new DepthOfFieldPass({
      getSceneColorTexture: () => color,
      getDepthTexture: () => depth,
    });
    const data = await submitAndRead(color, ROW, (encoder) => {
      const scene = encoder.beginRenderPass({
        colorAttachments: [{ view: color.createView(), loadOp: 'clear', storeOp: 'store' }],
        depthStencilAttachment: {
          view: depth.createView(),
          depthClearValue: 1,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
          stencilLoadOp: 'clear',
          stencilStoreOp: 'store',
        },
      });
      scene.setPipeline(draw);
      scene.draw(3);
      scene.end();
      pass.execute(encoder, { projectionMatrix: projection, focus } as unknown as CameraData);
    });
    const halves = new Uint16Array(data);
    const half = (bits: number) => {
      const exponent = (bits >> 10) & 31;
      const mantissa = bits & 1023;
      const size = exponent ? 2 ** (exponent - 15) * (1 + mantissa / 1024) : mantissa * 2 ** -24;
      return bits & 0x8000 ? -size : size;
    };
    // Across the middle row
    return (x: number) => [0, 1, 2].map((c) => half(halves[(64 * SIZE + x) * 4 + c]));
  }

  const red = 'vec3f(1.0, 0.0, 0.0)';
  const green = 'vec3f(0.0, 1.0, 0.0)';

  it('leaves the picture as it is without a focus', async () => {
    const row = await shoot({ distance: 2, color: red }, { distance: 20, color: green });
    expect([row(39), row(40)]).toEqual([
      [0, 1, 0],
      [1, 0, 0],
    ]);
  });

  it('keeps what is in focus sharp and out of the blur behind it', async () => {
    const row = await shoot(
      { distance: 2, color: red },
      { distance: 20, color: green },
      { distance: 2, blur: 0.06 },
    );
    for (let x = 40; x < 88; x++) expect(row(x)).toEqual([1, 0, 0]);
    for (const x of [10, 30, 36, 39, 88, 92]) {
      expect(row(x)[0]).toBeLessThan(0.02);
      expect(row(x)[1]).toBeCloseTo(1, 1);
    }
  });

  it('spreads what is in front of the focus over it, losing no light on the way', async () => {
    const row = await shoot(
      { distance: 1, color: red },
      { distance: 2, color: green },
      { distance: 2, blur: 0.06 },
    );
    expect(row(64)[0]).toBeCloseTo(1, 2);
    expect(row(41)[0]).toBeGreaterThan(0.6);
    expect(row(38)[0]).toBeGreaterThan(0.05);
    expect(row(38)[0]).toBeLessThan(0.95);
    for (const x of [20, 36, 38, 40, 64]) {
      const [r, g] = row(x);
      expect(r + g).toBeCloseTo(1, 1);
    }
    expect(row(20)).toEqual([0, 1, 0]);
  });

  it('blurs a range’s far side only: sharp up to its start, more and more to its end', async () => {
    const far = { start: 5, end: 20, radius: 0.03 };
    // How far the wall's outline has spread into the square, the square before or at its start
    const spread = async (square: number, wall: number) => {
      const row = await shoot(
        { distance: square, color: red },
        { distance: wall, color: green },
        { far },
      );
      return Array.from({ length: 24 }, (_, k) => row(40 + k)[1]).reduce((a, b) => a + b, 0);
    };
    expect(await spread(1, 5)).toBe(0);
    const row = await shoot({ distance: 1, color: red }, { distance: 20, color: green }, { far });
    expect([row(39)[0] < 0.02, row(40)]).toEqual([true, [1, 0, 0]]);
    // Both behind the start, the nearer one as blurred as it lies deep
    const [little, much, most] = [
      await spread(8, 60),
      await spread(19.9, 60),
      await spread(40, 60),
    ];
    expect(little).toBeLessThan(much);
    expect(most).toBeCloseTo(much, 1);
  });

  it('blurs a range’s near side over what is sharp behind it, the nearer the more', async () => {
    const near = { start: 1, end: 5, radius: 0.03 };
    // How far the square has spread over the wall, which is sharp
    const spread = async (square: number) => {
      const row = await shoot(
        { distance: square, color: red },
        { distance: 20, color: green },
        { near },
      );
      return Array.from({ length: 24 }, (_, k) => row(39 - k)[0]).reduce((a, b) => a + b, 0);
    };
    expect(await spread(5)).toBe(0);
    const [little, much, most] = [await spread(3), await spread(1), await spread(0.5)];
    expect(little).toBeGreaterThan(0);
    expect(little).toBeLessThan(much);
    expect(most).toBeCloseTo(much, 1);
  });

  it('blurs both sides of what two ranges leave sharp between them', async () => {
    const focus = {
      near: { start: 1, end: 3, radius: 0.03 },
      far: { start: 8, end: 20, radius: 0.03 },
    };
    const sharp = await shoot({ distance: 4, color: red }, { distance: 7, color: green }, focus);
    expect([sharp(39), sharp(40)]).toEqual([
      [0, 1, 0],
      [1, 0, 0],
    ]);
    const front = await shoot({ distance: 1, color: red }, { distance: 5, color: green }, focus);
    expect(front(38)[0]).toBeGreaterThan(0.05);
    const behind = await shoot({ distance: 20, color: red }, { distance: 30, color: green }, focus);
    expect(behind(41)[1]).toBeGreaterThan(0.05);
  });
});
