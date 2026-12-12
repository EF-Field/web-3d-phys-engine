import type { FrameData, RenderData } from '@renderer/frame/types';
import { globalContainer } from '@renderer/webGPU/core/decorators/DIContainer';
import { ServiceTokens } from '@renderer/webGPU/core/decorators';
import type { DrawItem } from '@renderer/webGPU/renderer/frame/DrawListBuilder';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HGRPEyeOverlayStage } from '../HGRPEyeOverlayStage';
import { HGRPFurPrepassStage } from '../HGRPFurPrepassStage';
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
  } as unknown as RenderData;
  return { renderable, pipelineKey: 'stage', viewDepth: 0 };
}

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

type Stage = {
  prepare(items: DrawItem[]): Promise<void>;
  encode(pass: GPURenderPassEncoder, items: DrawItem[], frame: FrameData): void;
};

const STAGES: [string, () => Stage][] = [
  ['eye overlay', () => new HGRPEyeOverlayStage({ getFrameBindGroup: () => ({}) } as never)],
  ['fur prepass', () => new HGRPFurPrepassStage({ getFrameBindGroup: () => ({}) } as never)],
  [
    'hair under the brow',
    () => new HGRPHairUnderBrowStage({ getFrameBindGroup: () => ({}) } as never, {} as never),
  ],
  [
    'outline',
    () =>
      Object.assign(new HGRPOutlineStage({ getFrameBindGroup: () => ({}) } as never), {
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
      createGeometryFromData: () => ({ indexCount: 3 }),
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
      stage.encode(recordingPass(bound), frameN, {} as FrameData);
      await next;
      expect(bound).toEqual([groupOf('iris')]);
    });
  }
});
