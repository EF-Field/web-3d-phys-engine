import { CameraData, FrameData, RenderData } from '@renderer/frame/types';
import { HGRP_STENCIL_EYE_BIT, hgrpHairYieldRef, HGRPMaterialDescriptor } from './material';
import { BindGroupManager } from '@renderer/webGPU/core/BindGroupManager';
import { GeometryManager } from '@renderer/webGPU/core/GeometryManager';
import { getOrCreateHGRPMaterialBindGroupLayout, hgrpStencilState } from './HGRPMaterialResources';
import { MaterialBinder } from '@renderer/webGPU/core/MaterialBinder';
import { MVPUniformManager, mvpBindingKey } from '@renderer/webGPU/core/MVPUniformManager';
import {
  RenderPipelineCache,
  RenderPipelineRequest,
} from '@renderer/webGPU/core/pipeline/PipelineCache';
import { createGltfVertexBufferLayout } from '@renderer/webGPU/core/pipeline/vertexLayouts';
import { hgrpPassShaderId } from './shaderModules';
import { ShaderManager } from '@renderer/webGPU/core/shaders/ShaderManager';
import { Inject, ServiceTokens } from '@renderer/webGPU/core/decorators';
import { WebGPUContext } from '@renderer/webGPU/core/WebGPUContext';
import { DrawItem, drawBindGroup } from '@renderer/webGPU/renderer/frame/DrawListBuilder';
import type { ForwardStageGlobals } from '@renderer/webGPU/core/materialFamily';
import type { HGRPRenderSettings } from './settings';
import { drawGeometryId } from '@renderer/webGPU/core/drawOwnership';
import { getOrCreateShadingFrameBindGroupLayout } from '@renderer/webGPU/core/shadingResources';
import { sceneDepthCompare } from '@renderer/frame/sceneDepth';

/**
 * HGRP Hair Under-Brow Stage
 *
 * Draws the hair strands inside the brow cut-out — the bangs _HairBrowMask marks — right
 * after the opaque walk, with the hair stencil yield (hgrp-shading-model §5:
 * Ref _HairStencilRef, ReadMask 16, GEqual): the strands skip every pixel the brow or the iris
 * stamped in the opaque walk and the body did not take back, so both show through the bangs at
 * full strength, while the face in front of them still hides them. The hair's main draw leaves these
 * strands out (materials/HGRPHair.wgsl), so nothing is drawn twice. Their depth is laid first,
 * under the same yield, and the shading draw tests Equal against it: a hair without a mask
 * yields whole (hgrpHairYieldsWhole), and its layers would each be shaded otherwise.
 *
 * The same strands are drawn a second time, after the outline hulls, ONLY over the pixels they
 * yielded, blended at HGRPRenderSettings.hairOverBrowOpacity — the translucent veil the bangs are
 * in the reference renders over the brows and eyes (encodeOverBrow).
 *
 * Same shading and vertex stage as the hair material; only the discard polarity, the stencil
 * and the blend differ, which the semantic pipeline key cannot express — so the pipelines are
 * pass-private, one per mode and Hair permutation met.
 */

type UnderBrowMode = 'depth' | 'yield' | 'over';

// Passes only where the eye bit is set (ref & 16 = 0 < stencil & 16), i.e. exactly the pixels
// the yield skipped; writes nothing.
const OVER_BROW_STENCIL: GPUStencilFaceState = { compare: 'less' };

// Whether the camera looks at the head from its front half: the camera axis against the forward
// axis of the hair's object frame (the posed head joint, else the model), the frame and the axis
// the shaders read the face's azimuth in (lighting/hgrp_lighting.wgsl hgrp_object_to_world).
function facesCamera(renderable: RenderData, camera: CameraData): boolean {
  const model = renderable.worldMatrix;
  const joint = (renderable.material as HGRPMaterialDescriptor).objectFrameJoint;
  const palette = renderable.boneMatrices;
  let x = 0;
  let y = 0;
  let z = 1;
  if (joint !== undefined && palette) {
    x = palette[joint * 16 + 8];
    y = palette[joint * 16 + 9];
    z = palette[joint * 16 + 10];
  }
  const forwardX = model[0] * x + model[4] * y + model[8] * z;
  const forwardY = model[1] * x + model[5] * y + model[9] * z;
  const forwardZ = model[2] * x + model[6] * y + model[10] * z;
  return (
    forwardX * camera.forward[0] + forwardY * camera.forward[1] + forwardZ * camera.forward[2] < 0
  );
}

// The reference of a hair's yield draws this frame. Brows and eyes show through hair for a
// viewer in front of the face only: from behind the head the reference carries the eye bit, with
// which the yield passes everywhere and the veil nowhere, so the hair covers what is behind it
// as any surface does.
function yieldRef(renderable: RenderData, camera: CameraData): number {
  const ref = hgrpHairYieldRef(renderable.material as HGRPMaterialDescriptor);
  return facesCamera(renderable, camera) ? ref : ref | HGRP_STENCIL_EYE_BIT;
}
export class HGRPHairUnderBrowStage {
  private readonly pipelines = new RenderPipelineCache(() => this.device);

  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.WEBGPU_CONTEXT) private accessor context!: WebGPUContext;
  @Inject(ServiceTokens.SHADER_MANAGER) private accessor shaderManager!: ShaderManager;
  @Inject(ServiceTokens.BIND_GROUP_MANAGER) private accessor bindGroupManager!: BindGroupManager;
  @Inject(ServiceTokens.MATERIAL_BINDER) private accessor materialBinder!: MaterialBinder;
  @Inject(ServiceTokens.MVP_UNIFORM_MANAGER) private accessor mvpUniformManager!: MVPUniformManager;
  @Inject(ServiceTokens.GEOMETRY_MANAGER) private accessor geometryManager!: GeometryManager;

  constructor(
    private readonly globals: ForwardStageGlobals,
    private readonly settings: HGRPRenderSettings,
  ) {}

  /**
   * What prepare resolves for these draws, built ahead of the frame that first draws them:
   * the pipelines compile off the frame (RenderPipelineCache).
   */
  async preload(items: DrawItem[]): Promise<void> {
    const compiling: Promise<unknown>[] = [];
    const bound = new Set<string>();
    for (const { renderable } of items) {
      const material = renderable.material as HGRPMaterialDescriptor;
      compiling.push(
        this.pipelines.compile(this.pipelineRequest(material, 'depth')),
        this.pipelines.compile(this.pipelineRequest(material, 'yield')),
        this.pipelines.compile(this.pipelineRequest(material, 'over')),
      );
      this.geometryManager.drawGeometry(drawGeometryId(renderable), renderable.geometryData);
      if (!bound.has(renderable.materialKey)) {
        bound.add(renderable.materialKey);
        await this.materialBinder.ensureMaterialBindings(renderable);
      }
    }
    await Promise.all(compiling);
  }

  async prepare(items: DrawItem[]): Promise<void> {
    const bound = new Map<string, GPUBindGroup | undefined>();
    for (const item of items) {
      const { renderable } = item;
      const material = renderable.material as HGRPMaterialDescriptor;
      item.pipeline = this.pipelines.get(this.pipelineRequest(material, 'yield'));
      item.geometry = this.geometryManager.drawGeometry(
        drawGeometryId(renderable),
        renderable.geometryData,
      );
      let bindGroup = bound.get(renderable.materialKey);
      if (!bindGroup) {
        bindGroup = (await this.materialBinder.ensureMaterialBindings(renderable)).group2;
        bound.set(renderable.materialKey, bindGroup);
      }
      item.bindGroup = bindGroup;
    }
  }

  /**
   * Encode the under-brow draws. Runs right after the opaque walk, so every stamp the brow
   * left and the body took back is in the stencil; the caller's encode-state cache is invalid
   * afterwards.
   */
  encode(renderPass: GPURenderPassEncoder, items: DrawItem[], frameData: FrameData): void {
    this.encodeWith(renderPass, items, frameData, (item) =>
      this.pipelines.get(
        this.pipelineRequest(item.renderable.material as HGRPMaterialDescriptor, 'depth'),
      ),
    );
    this.encodeWith(renderPass, items, frameData, (item) => item.pipeline!);
  }

  /**
   * Encode the veil: the same strands over the brow and iris pixels they yielded, blended at
   * HGRPRenderSettings.hairOverBrowOpacity. Runs after the outline hulls, which skip those
   * pixels; the caller's encode-state cache is invalid afterwards.
   */
  encodeOverBrow(renderPass: GPURenderPassEncoder, items: DrawItem[], frameData: FrameData): void {
    const opacity = this.settings.hairOverBrowOpacity;
    if (opacity <= 0) {
      return;
    }
    renderPass.setBlendConstant([opacity, opacity, opacity, opacity]);
    this.encodeWith(renderPass, items, frameData, (item) =>
      this.pipelines.get(
        this.pipelineRequest(item.renderable.material as HGRPMaterialDescriptor, 'over'),
      ),
    );
  }

  private encodeWith(
    renderPass: GPURenderPassEncoder,
    items: DrawItem[],
    frameData: FrameData,
    pipelineOf: (item: DrawItem) => GPURenderPipeline,
  ): void {
    if (items.length === 0) {
      return;
    }

    renderPass.setBindGroup(3, this.globals.getFrameBindGroup());

    let boundPipeline: GPURenderPipeline | undefined;
    let boundMaterialKey: string | undefined;
    let boundStencilRef: number | undefined;
    let boundGeometryId: string | undefined;
    let boundMvpKey: string | undefined;

    for (const item of items) {
      const { renderable } = item;
      const geometry = item.geometry!;

      const pipeline = pipelineOf(item);
      if (pipeline !== boundPipeline) {
        renderPass.setPipeline(pipeline);
        boundPipeline = pipeline;
      }
      if (renderable.materialKey !== boundMaterialKey) {
        renderPass.setBindGroup(2, drawBindGroup(item));
        boundMaterialKey = renderable.materialKey;
      }
      const stencilRef = yieldRef(renderable, frameData.scene.camera);
      if (stencilRef !== boundStencilRef) {
        renderPass.setStencilReference(stencilRef);
        boundStencilRef = stencilRef;
      }
      if (renderable.geometryId !== boundGeometryId) {
        renderPass.setVertexBuffer(0, geometry.vertexBuffer);
        renderPass.setIndexBuffer(geometry.indexBuffer, geometry.indexFormat);
        boundGeometryId = renderable.geometryId;
      }
      const mvpKey = mvpBindingKey(renderable, geometry);
      if (mvpKey !== boundMvpKey) {
        const mvpBindGroup = this.mvpUniformManager.updateMVPUniforms(
          renderable,
          geometry,
          frameData,
        );
        renderPass.setBindGroup(1, mvpBindGroup);
        boundMvpKey = mvpKey;
      }

      renderPass.drawIndexed(geometry.indexCount);
    }
  }

  private pipelineRequest(
    material: HGRPMaterialDescriptor,
    mode: UnderBrowMode,
  ): RenderPipelineRequest {
    const shaderId = hgrpPassShaderId('hairUnderBrow', material.permutation);
    const key = `${shaderId}:${material.cullMode}:${mode}`;
    return {
      key: key,
      describe: () => {
        const shaderModule = this.shaderManager.getShaderModule(shaderId);

        const timeLayout = this.bindGroupManager.getBindGroupLayout('timeBindGroupLayout');
        const mvpLayout = this.bindGroupManager.getBindGroupLayout('mvpBindGroupLayout');
        if (!timeLayout || !mvpLayout) {
          throw new Error('Time/MVP bind group layouts not found for the hair under-brow pipeline');
        }
        const hairLayout = getOrCreateHGRPMaterialBindGroupLayout(
          this.bindGroupManager,
          material.permutation,
        );
        const frameLayout = getOrCreateShadingFrameBindGroupLayout(this.bindGroupManager);

        return {
          label: `hgrp_hair_under_brow_pipeline:${key}`,
          layout: this.device.createPipelineLayout({
            label: `hgrp_hair_under_brow_pipeline_layout:${shaderId}`,
            bindGroupLayouts: [timeLayout, mvpLayout, hairLayout, frameLayout],
          }),
          vertex: {
            module: shaderModule,
            entryPoint: 'vs_main',
            buffers: [createGltfVertexBufferLayout()],
          },
          fragment: {
            module: shaderModule,
            entryPoint: mode === 'depth' ? 'fs_depth' : 'fs_main',
            targets: [
              mode !== 'over'
                ? {
                    format: this.context.getSceneColorFormat(),
                    writeMask: mode === 'depth' ? 0 : GPUColorWrite.ALL,
                  }
                : {
                    format: this.context.getSceneColorFormat(),
                    blend: {
                      color: {
                        srcFactor: 'constant',
                        dstFactor: 'one-minus-constant',
                        operation: 'add',
                      },
                      alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
                    },
                  },
            ],
          },
          primitive: {
            topology: 'triangle-list',
            cullMode: material.cullMode,
            frontFace: 'ccw',
          },
          // The depth draw tests against everything the opaque walk drew, and the yield shades
          // what it left. The veil tests against the brow and iris it covers
          // and leaves their depth in place.
          depthStencil:
            mode !== 'over'
              ? {
                  format: this.context.getDepthStencilFormat(),
                  depthWriteEnabled: mode === 'depth',
                  depthCompare: sceneDepthCompare(mode === 'depth' ? 'less' : 'equal'),
                  ...hgrpStencilState('hairYield'),
                }
              : {
                  format: this.context.getDepthStencilFormat(),
                  depthWriteEnabled: false,
                  depthCompare: sceneDepthCompare('less'),
                  stencilFront: OVER_BROW_STENCIL,
                  stencilBack: OVER_BROW_STENCIL,
                  stencilReadMask: HGRP_STENCIL_EYE_BIT,
                  stencilWriteMask: 0,
                },
        };
      },
    };
  }
}
