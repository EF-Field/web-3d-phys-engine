import type { FrameData, RenderData } from '../../../frame/types';
import { mvpBindingKey, type MVPUniformManager } from '../../core/MVPUniformManager';
import type { GeometryCacheItem } from '../../core/types';
import { type DrawItem, drawBindGroup } from './DrawListBuilder';

/**
 * The geometry and transform state of a walk over draws, re-issued only when its identity key
 * changes: the vertex and index buffers by geometryId, the transform group by mvpBindingKey
 * (equal uniformKey ⇒ identical matrices, so the upload and the bind skip together). Each walk
 * owns one; a stage that binds its own buffers or transform group in between invalidates it.
 */
export class DrawBindings {
  private geometryId?: string;
  private transformKey?: string;

  /** @param transformGroup the group the walk's pipelines bind the transforms at */
  constructor(
    private readonly mvpUniformManager: MVPUniformManager,
    private readonly transformGroup = 1,
  ) {}

  bindGeometry(
    renderPass: GPURenderPassEncoder,
    renderable: RenderData,
    geometry: GeometryCacheItem,
  ): void {
    if (renderable.geometryId === this.geometryId) return;
    renderPass.setVertexBuffer(0, geometry.vertexBuffer);
    renderPass.setIndexBuffer(geometry.indexBuffer, geometry.indexFormat);
    this.geometryId = renderable.geometryId;
  }

  bindTransform(
    renderPass: GPURenderPassEncoder,
    renderable: RenderData,
    geometry: GeometryCacheItem,
    frameData: FrameData,
  ): void {
    const key = mvpBindingKey(renderable, geometry);
    if (key === this.transformKey) return;
    renderPass.setBindGroup(
      this.transformGroup,
      this.mvpUniformManager.updateMVPUniforms(renderable, geometry, frameData),
    );
    this.transformKey = key;
  }

  invalidate(): void {
    this.geometryId = undefined;
    this.transformKey = undefined;
  }
}

/** How a family stage's items are encoded (ForwardStageGlobals.encodeItems). */
export interface DrawItemEncoding {
  /** Set once ahead of the items; none leaves the pass's current reference. */
  stencilReference?: number;
  /** The item's pipeline; by default the one its prepare resolved (DrawItem.pipeline). */
  pipelineOf?(item: DrawItem): GPURenderPipeline;
  /** Pass state an item's material sets, ahead of its draw. */
  beforeDraw?(item: DrawItem): void;
}

/**
 * Encodes prepared items (geometry and group 2 resolved) in order under the shading frame group,
 * setting only the state that changes between them. They share their main draws' transform
 * groups, uploaded under the same uniformKey.
 */
export function encodeDrawItems(
  renderPass: GPURenderPassEncoder,
  items: readonly DrawItem[],
  frameData: FrameData,
  frameBindGroup: GPUBindGroup,
  mvpUniformManager: MVPUniformManager,
  encoding: DrawItemEncoding = {},
): void {
  if (items.length === 0) return;
  renderPass.setBindGroup(3, frameBindGroup);
  if (encoding.stencilReference !== undefined) {
    renderPass.setStencilReference(encoding.stencilReference);
  }

  const bindings = new DrawBindings(mvpUniformManager);
  let boundPipeline: GPURenderPipeline | undefined;
  let boundMaterialKey: string | undefined;
  for (const item of items) {
    const { renderable } = item;
    const geometry = item.geometry!;
    const pipeline = encoding.pipelineOf ? encoding.pipelineOf(item) : item.pipeline!;
    if (pipeline !== boundPipeline) {
      renderPass.setPipeline(pipeline);
      boundPipeline = pipeline;
    }
    if (renderable.materialKey !== boundMaterialKey) {
      renderPass.setBindGroup(2, drawBindGroup(item));
      boundMaterialKey = renderable.materialKey;
    }
    encoding.beforeDraw?.(item);
    bindings.bindGeometry(renderPass, renderable, geometry);
    bindings.bindTransform(renderPass, renderable, geometry, frameData);
    renderPass.drawIndexed(geometry.indexCount);
  }
}
