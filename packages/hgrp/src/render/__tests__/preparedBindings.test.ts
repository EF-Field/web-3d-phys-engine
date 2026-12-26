import type { FrameData, RenderData } from '@renderer/frame/types';
import { globalContainer } from '@renderer/webGPU/core/decorators/DIContainer';
import { ServiceTokens } from '@renderer/webGPU/core/decorators';
import type { DrawItem } from '@renderer/webGPU/renderer/frame/DrawListBuilder';
import { StageGlobals } from '@renderer/webGPU/renderer/frame/stageGlobals';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HGRPDepthPrepassStage } from '../HGRPDepthPrepassStage';
import { HGRPHairUnderBrowStage } from '../HGRPHairUnderBrowStage';
import { HGRPOutlineStage } from '../HGRPOutlineStage';

vi.hoisted(() => {
  Object.assign(globalThis, { GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 } });
});

// A material's group 2, one per materialKey
const groups = new Map<string, GPUBindGroup>();
const groupOf = (key: string) => {
  let group = groups.get(key);
  if (!group) {
    group = { label: key } as GPUBindGroup;
    groups.set(key, group);
  }
  return group;
};

// Resolved a task later, as a binding that waits on a texture is
async function bindingOf(renderable: RenderData): Promise<GPUBindGroup> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  return groupOf(renderable.materialKey);
}

function draw(materialKey: string): DrawItem {
  const renderable = {
    materialKey,
    geometryId: `${materialKey}/geometry`,
    uniformKey: `${materialKey}/uniform`,
    assetId: 'character',
    material: { variant: 'CharacterNPR_Eye', alphaMode: 'opaque', floats: {} },
    geometryData: {},
    worldMatrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
  } as unknown as RenderData;
  return { renderable, pipelineKey: 'stage', viewDepth: 0 };
}

// The frame the stages read: its camera alone
const FRAME = { scene: { camera: { forward: [0, 0, -1] } } } as unknown as FrameData;

// What a render pass is asked to bind at group 2, in order
function recordingPass(bound: GPUBindGroup[]): GPURenderPassEncoder {
  return {
    setPipeline() {},
    setBindGroup(index: number, group: GPUBindGroup) {
      if (index === 2) bound.push(group);
    },
    setStencilReference() {},
    setVertexBuffer() {},
    setIndexBuffer() {},
    drawIndexed() {},
  } as unknown as GPURenderPassEncoder;
}

// The renderer's own, its frame group a stand-in
const globals = () => new StageGlobals(() => ({}) as GPUBindGroup);

type Stage = {
  prepare(items: DrawItem[]): Promise<void>;
  encode(pass: GPURenderPassEncoder, items: DrawItem[], frame: FrameData): void;
};

const STAGES: [string, () => Stage][] = [
  ['depth prepass', () => new HGRPDepthPrepassStage(globals())],
  ['hair under the brow', () => new HGRPHairUnderBrowStage(globals(), {} as never)],
  [
    'outline',
    () =>
      Object.assign(new HGRPOutlineStage(globals()), {
        hgrpBinder: { ensureOutlineBindGroup: bindingOf },
      }),
  ],
];

describe('a material stage between a prepare and its encode', () => {
  beforeEach(() => {
    globalContainer.provideValue(ServiceTokens.MATERIAL_BINDER, {
      ensureMaterialBindings: async (renderable: RenderData) => ({
        group2: await bindingOf(renderable),
      }),
    } as never);
    globalContainer.provideValue(ServiceTokens.GEOMETRY_MANAGER, {
      drawGeometry: () => ({ indexCount: 3 }),
    } as never);
    globalContainer.provideValue(ServiceTokens.MVP_UNIFORM_MANAGER, {
      updateMVPUniforms: () => ({}),
    } as never);
  });
  afterEach(() => globalContainer.clear());

  for (const [name, create] of STAGES) {
    it(`binds the material groups its own prepare resolved, whatever prepare ran since (${name})`, async () => {
      const stage = create();
      // Its pipelines are not what is under test
      Object.assign(stage, { pipelines: { get: () => ({}) }, pipelineRequest: () => ({}) });
      // Frame N draws the iris; a prepare of another list, run before N encodes, draws another
      // material only
      const frameN = [draw('iris')];
      const frameNext = [draw('hair')];
      await stage.prepare(frameN);
      const next = stage.prepare(frameNext);
      const bound: GPUBindGroup[] = [];
      stage.encode(recordingPass(bound), frameN, FRAME);
      await next;
      // A stage may draw the list more than once
      expect([...new Set(bound)]).toEqual([groupOf('iris')]);
    });
  }

  it('has a hair yield to the eyes for a camera in front of the head only', async () => {
    const stage = new HGRPHairUnderBrowStage(globals(), {} as never);
    Object.assign(stage, { pipelines: { get: () => ({}) }, pipelineRequest: () => ({}) });
    const hair = [draw('hair')];
    await stage.prepare(hair);
    const refs = (forward: number[]) => {
      const seen: number[] = [];
      const pass = Object.assign(recordingPass([]), {
        setStencilReference: (ref: number) => seen.push(ref),
      });
      stage.encode(pass, hair, { scene: { camera: { forward } } } as unknown as FrameData);
      return [...new Set(seen)];
    };
    // The model faces +z: a camera looking down -z sees its face
    expect(refs([0, 0, -1])).toEqual([36]);
    expect(refs([0, 0, 1])).toEqual([52]);
  });
});
