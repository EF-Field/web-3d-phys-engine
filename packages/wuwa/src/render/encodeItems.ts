import type { FrameData } from '@renderer/frame/types';
import { mvpBindingKey, type MVPUniformManager } from '@renderer/webGPU/core/MVPUniformManager';
import { type DrawItem, drawBindGroup } from '@renderer/webGPU/renderer/frame/DrawListBuilder';

export interface ItemEncoding {
  mvpUniformManager: MVPUniformManager;
  // The shading frame's bind group (group 3)
  frameBindGroup: GPUBindGroup;
  stencilReference: number;
  pipelineOf(item: DrawItem): GPURenderPipeline;
  // Pass state an item's material sets, ahead of its draw
  beforeDraw?(item: DrawItem): void;
}

/**
 * Encodes a family stage's prepared items (geometry and group 2 resolved) in order, setting only
 * the state that changes between them. They share their main draws' transform groups, uploaded
 * under the same uniformKey.
 */
export function encodeItems(
  renderPass: GPURenderPassEncoder,
  items: readonly DrawItem[],
  frameData: FrameData,
  encoding: ItemEncoding,
): void {
  if (items.length === 0) return;
  renderPass.setBindGroup(3, encoding.frameBindGroup);
  renderPass.setStencilReference(encoding.stencilReference);

  let boundPipeline: GPURenderPipeline | undefined;
  let boundMaterialKey: string | undefined;
  let boundGeometryId: string | undefined;
  let boundMvpKey: string | undefined;
  for (const item of items) {
    const { renderable } = item;
    const geometry = item.geometry!;
    const pipeline = encoding.pipelineOf(item);
    if (pipeline !== boundPipeline) {
      renderPass.setPipeline(pipeline);
      boundPipeline = pipeline;
    }
    if (renderable.materialKey !== boundMaterialKey) {
      renderPass.setBindGroup(2, drawBindGroup(item));
      boundMaterialKey = renderable.materialKey;
    }
    encoding.beforeDraw?.(item);
    if (renderable.geometryId !== boundGeometryId) {
      renderPass.setVertexBuffer(0, geometry.vertexBuffer);
      renderPass.setIndexBuffer(geometry.indexBuffer, geometry.indexFormat);
      boundGeometryId = renderable.geometryId;
    }
    const mvpKey = mvpBindingKey(renderable, geometry);
    if (mvpKey !== boundMvpKey) {
      renderPass.setBindGroup(
        1,
        encoding.mvpUniformManager.updateMVPUniforms(renderable, geometry, frameData),
      );
      boundMvpKey = mvpKey;
    }
    renderPass.drawIndexed(geometry.indexCount);
  }
}
