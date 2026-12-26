import type { FrameData } from '../../../frame/types';
import { BindGroupManager } from '../../core/BindGroupManager';
import { Inject, ServiceTokens } from '../../core/decorators';
import type { ForwardStageGlobals } from '../../core/materialFamily';
import { MVPUniformManager } from '../../core/MVPUniformManager';
import { getOrCreateShadingFrameBindGroupLayout } from '../../core/shadingResources';
import { WebGPUContext } from '../../core/WebGPUContext';
import type { DrawItem } from './DrawListBuilder';
import { type DrawItemEncoding, encodeDrawItems } from './encodeDrawItems';

/** The renderer's side of ForwardStageGlobals. */
export class StageGlobals implements ForwardStageGlobals {
  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.WEBGPU_CONTEXT) private accessor context!: WebGPUContext;
  @Inject(ServiceTokens.BIND_GROUP_MANAGER) private accessor bindGroupManager!: BindGroupManager;
  @Inject(ServiceTokens.MVP_UNIFORM_MANAGER) private accessor mvpUniformManager!: MVPUniformManager;

  constructor(readonly getFrameBindGroup: () => GPUBindGroup) {}

  pipelineLayout(group2: GPUBindGroupLayout, label: string): GPUPipelineLayout {
    const time = this.bindGroupManager.getBindGroupLayout('timeBindGroupLayout');
    const mvp = this.bindGroupManager.getBindGroupLayout('mvpBindGroupLayout');
    if (!time || !mvp) throw new Error(`Time/MVP bind group layouts not found for ${label}`);
    return this.device.createPipelineLayout({
      label,
      bindGroupLayouts: [
        time,
        mvp,
        group2,
        getOrCreateShadingFrameBindGroupLayout(this.bindGroupManager),
      ],
    });
  }

  colorFormat(): GPUTextureFormat {
    return this.context.getSceneColorFormat();
  }

  depthStencilFormat(): GPUTextureFormat {
    return this.context.getDepthStencilFormat();
  }

  encodeItems(
    renderPass: GPURenderPassEncoder,
    items: readonly DrawItem[],
    frameData: FrameData,
    encoding?: DrawItemEncoding,
  ): void {
    encodeDrawItems(
      renderPass,
      items,
      frameData,
      this.getFrameBindGroup(),
      this.mvpUniformManager,
      encoding,
    );
  }
}
