import { FrameData, RenderData } from '@renderer/frame/types';
import { preparedBindGroup } from '../frame/DrawListBuilder';
import { Inject, ServiceTokens } from '../../core/decorators';
import { WebGPUContext } from '../../core/WebGPUContext';
import gltfMorphingShader from '../../core/shaders/core/gltf_morphing.wgsl';
import gltfSkinningShader from '../../core/shaders/core/gltf_skinning.wgsl';
import unityUvShader from '../../core/shaders/core/unity_uv.wgsl';
import depthPrepassShader from '../../core/shaders/passes/depth_prepass.wgsl';
import { BindGroupManager } from '../../core/BindGroupManager';
import { GeometryManager } from '../../core/GeometryManager';
import type { FamilyDepthHooks, MaterialFamilies, MaterialFamily } from '../../core/materialFamily';
import { MVPUniformManager, mvpBindingKey } from '../../core/MVPUniformManager';
import { RenderPipelineCache, RenderPipelineRequest } from '../../core/pipeline/PipelineCache';
import { createGltfVertexBufferLayout } from '../../core/pipeline/vertexLayouts';
import { GPUPassTimer } from '../../core/GPUPassTimer';
import { drawGeometryId } from '../../core/drawOwnership';
import {
  DEPTH_CLIP_GROUP,
  getOrCreateEmptyBindGroup,
  getOrCreateEmptyBindGroupLayout,
} from '../../core/shadingResources';
import { SCENE_DEPTH_CLEAR, sceneDepthCompare } from '../../../frame/sceneDepth';

// A renderable a material family draws into the prepass
/**
 * A draw of a frame's depth prepass, with the bind group its dissolve clip binds, resolved by
 * `prepare`: the frame's own, never a table on the pass.
 */
export interface PrepassDraw {
  renderable: RenderData;
  family: MaterialFamily;
  depth: FamilyDepthHooks;
  clips: boolean;
  dissolveGroup?: GPUBindGroup;
}

/** The prepass targets are recreated on resize, so their views arrive as closures. */
export interface DepthPrepassTargets {
  getDepthView(): GPUTextureView;
  getVelocityView(): GPUTextureView;
}

// Screen motion since the previous frame (passes/depth_prepass.wgsl fs_main): a uv offset
// and a view distance, which half floats hold to well under a pixel
export const VELOCITY_FORMAT: GPUTextureFormat = 'rgba16float';

/**
 * Depth Prepass
 *
 * Renders the material families' prepass draws (MaterialFamily.depth: the HGRP character's
 * opaque + mask draws) into its own depth texture and their screen motion into the velocity
 * target the TAA reads,
 * which the forward pass samples for screen-space effects — the depth rim needs the scene
 * depth around a fragment while that fragment is being shaded, which the forward pass's own
 * depth attachment cannot provide. The game runs the same structure (its opaque materials
 * carry _ZTest Equal — evidence of a completed depth prepass).
 *
 * v1 scope: HGRP renderables only (the character — everything the rim reads edges from;
 * absent objects read as far plane, which the edge test treats as a silhouette, the desired
 * outcome). Cutout alpha is not evaluated (clipped regions leave depth — minor rim artifact
 * on cloth cutouts); a dissolving material (VFX_CHARACTER_DISSOLVE) is clipped, through its
 * own pipeline, exactly as its color pass clips it. The forward pass still writes its own
 * depth attachment; converging on
 * ZTest-Equal reuse of this texture is a later optimization.
 * Renderer-private, constructor-wired — same rules as ForwardPass.
 */
export class DepthPrepass {
  // One module per family: each splices its own clip
  private readonly shaderModules = new Map<MaterialFamily, GPUShaderModule>();
  private readonly pipelines = new RenderPipelineCache(() => this.device);
  // This frame's dissolve clip bind group per dissolving material, resolved in prepare

  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.GPU_PASS_TIMER) private accessor gpuPassTimer!: GPUPassTimer;
  @Inject(ServiceTokens.WEBGPU_CONTEXT) private accessor context!: WebGPUContext;
  @Inject(ServiceTokens.BIND_GROUP_MANAGER) private accessor bindGroupManager!: BindGroupManager;
  @Inject(ServiceTokens.MVP_UNIFORM_MANAGER) private accessor mvpUniformManager!: MVPUniformManager;
  @Inject(ServiceTokens.GEOMETRY_MANAGER) private accessor geometryManager!: GeometryManager;
  @Inject(ServiceTokens.MATERIAL_FAMILIES) private accessor families!: MaterialFamilies;

  constructor(private readonly targets: DepthPrepassTargets) {}

  /**
   * What the pass needs to draw these renderables, built ahead of the frame that first draws
   * them: their geometry and clip bindings, and the pipelines compiled off the frame.
   */
  async preload(frameData: FrameData): Promise<void> {
    const compiling: Promise<unknown>[] = [];
    for (const draw of this.draws(frameData)) {
      compiling.push(this.pipelines.compile(this.pipelineRequest(draw.family, draw.clips)));
      this.geometryManager.drawGeometry(
        drawGeometryId(draw.renderable),
        draw.renderable.geometryData,
      );
      if (draw.clips) await draw.depth.bindClip(draw.renderable);
    }
    await Promise.all(compiling);
  }

  /** The frame's draws, with the dissolving materials' clip bindings the synchronous encode reads. */
  async prepare(frameData: FrameData): Promise<PrepassDraw[]> {
    const draws = this.draws(frameData);
    const dissolves = new Map<string, GPUBindGroup>();
    for (const draw of draws) {
      if (!draw.clips) continue;
      const key = draw.renderable.materialKey;
      draw.dissolveGroup = dissolves.get(key) ?? (await draw.depth.bindClip(draw.renderable));
      dissolves.set(key, draw.dissolveGroup);
    }
    return draws;
  }

  execute(commandEncoder: GPUCommandEncoder, frameData: FrameData, draws: PrepassDraw[]): void {
    // The pass always runs: rim sampling expects a cleared (far-plane) texture even when
    // nothing is drawn into it.
    const renderPass = commandEncoder.beginRenderPass({
      label: 'depth_prepass',
      timestampWrites: this.gpuPassTimer.timestampWrites(commandEncoder, 'depthPrepass'),
      // Cleared to w = 0: no character here, the TAA reprojects by the depth alone
      colorAttachments: [
        {
          view: this.targets.getVelocityView(),
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: this.targets.getDepthView(),
        depthClearValue: SCENE_DEPTH_CLEAR,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });

    if (draws.length > 0) {
      // Solid draws first, then the dissolving ones under the clip pipeline
      const ordered = [
        ...draws.filter((draw) => !draw.clips),
        ...draws.filter((draw) => draw.clips),
      ];
      let boundPipeline: GPURenderPipeline | undefined;
      let boundDissolve: GPUBindGroup | undefined;
      let boundGeometryId: string | undefined;
      let boundMvpKey: string | undefined;
      for (const { renderable, family, clips, dissolveGroup } of ordered) {
        const dissolve = clips ? preparedBindGroup(dissolveGroup, renderable) : undefined;
        const pipeline = this.pipelines.get(this.pipelineRequest(family, !!dissolve));
        if (pipeline !== boundPipeline) {
          renderPass.setPipeline(pipeline);
          if (dissolve) {
            const empty = getOrCreateEmptyBindGroup(this.bindGroupManager);
            renderPass.setBindGroup(1, empty);
            renderPass.setBindGroup(2, empty);
          }
          boundPipeline = pipeline;
        }
        if (dissolve && dissolve !== boundDissolve) {
          renderPass.setBindGroup(DEPTH_CLIP_GROUP, dissolve);
          boundDissolve = dissolve;
        }
        const geometry = this.geometryManager.drawGeometry(
          drawGeometryId(renderable),
          renderable.geometryData,
        );
        const mvpKey = mvpBindingKey(renderable, geometry);
        if (mvpKey !== boundMvpKey) {
          const mvpBindGroup = this.mvpUniformManager.updateMVPUniforms(
            renderable,
            geometry,
            frameData,
          );
          renderPass.setBindGroup(0, mvpBindGroup);
          boundMvpKey = mvpKey;
        }
        if (renderable.geometryId !== boundGeometryId) {
          renderPass.setVertexBuffer(0, geometry.vertexBuffer);
          renderPass.setIndexBuffer(geometry.indexBuffer, geometry.indexFormat);
          boundGeometryId = renderable.geometryId;
        }
        renderPass.drawIndexed(geometry.indexCount);
      }
    }

    renderPass.end();
  }

  private draws(frameData: FrameData): PrepassDraw[] {
    const draws: PrepassDraw[] = [];
    for (const renderable of frameData.renderables) {
      if (renderable.shadowOnly) continue;
      const family = this.families.of(renderable.material.materialType);
      const depth = family?.depth;
      if (family && depth?.inDepthPrepass(renderable.material)) {
        draws.push({ renderable, family, depth, clips: depth.clips(renderable.material) });
      }
    }
    return draws;
  }

  private ensureShaderModule(family: MaterialFamily, depth: FamilyDepthHooks): GPUShaderModule {
    let module = this.shaderModules.get(family);
    if (!module) {
      module = this.device.createShaderModule({
        label: 'depth_prepass_shader',
        // Standalone pass source, so the shared skinning fragment and the dissolve clip are
        // spliced in here rather than through the material-shader include machinery
        code: `${gltfMorphingShader}\n${gltfSkinningShader}\n${unityUvShader}\n${depth.clipWgsl()}\n${depthPrepassShader}`,
      });
      this.shaderModules.set(family, module);
    }
    return module;
  }

  private pipelineRequest(family: MaterialFamily, dissolve: boolean): RenderPipelineRequest {
    return {
      key: `${family.materialType}:${dissolve ? 'dissolve' : 'solid'}`,
      describe: () => this.describePipeline(family, family.depth!, dissolve),
    };
  }

  private describePipeline(
    family: MaterialFamily,
    depth: FamilyDepthHooks,
    dissolve: boolean,
  ): GPURenderPipelineDescriptor {
    const mvpLayout = this.bindGroupManager.getBindGroupLayout('mvpBindGroupLayout');
    if (!mvpLayout) {
      throw new Error('MVP bind group layout not found for the depth prepass pipeline');
    }
    const empty = getOrCreateEmptyBindGroupLayout(this.bindGroupManager);
    const label = dissolve ? 'depth_prepass_dissolve' : 'depth_prepass';
    const shaderModule = this.ensureShaderModule(family, depth);

    return {
      label: `${label}_pipeline`,
      layout: this.device.createPipelineLayout({
        label: `${label}_pipeline_layout`,
        bindGroupLayouts: dissolve ? [mvpLayout, empty, empty, depth.clipLayout()] : [mvpLayout],
      }),
      vertex: {
        module: shaderModule,
        entryPoint: dissolve ? 'vs_dissolve' : 'vs_main',
        buffers: [createGltfVertexBufferLayout()],
      },
      // The solid pipeline writes the velocity; the dissolve one discards what the color pass
      // dissolves and writes no velocity (a dissolve is brief, the TAA falls back on the
      // depth there). Cull nothing so open/double-sided surfaces (skirts, hair cards) leave
      // complete depth.
      fragment: dissolve
        ? {
            module: shaderModule,
            entryPoint: 'fs_dissolve',
            targets: [{ format: VELOCITY_FORMAT, writeMask: 0 }],
          }
        : { module: shaderModule, entryPoint: 'fs_main', targets: [{ format: VELOCITY_FORMAT }] },
      primitive: { topology: 'triangle-list', cullMode: 'none', frontFace: 'ccw' },
      depthStencil: {
        format: this.context.getPrepassDepthFormat(),
        depthWriteEnabled: true,
        depthCompare: sceneDepthCompare('less'),
      },
    };
  }
}
