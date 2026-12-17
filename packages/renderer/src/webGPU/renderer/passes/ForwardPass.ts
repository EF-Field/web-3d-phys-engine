import { PMXModel } from '../../../assets/PMXModel';
import { materialFaceCulling } from '../../../material/types';
import { BindGroupManager } from '../../core/BindGroupManager';
import { Inject, ServiceTokens } from '../../core/decorators';
import { FrameData, ParticleBatch, RenderData } from '../../../frame/types';
import { GeometryManager } from '../../core/GeometryManager';
import { MaterialBinder, MaterialBindings, MaterialSource } from '../../core/MaterialBinder';
import type {
  FamilyForwardStage,
  FamilyStageDraws,
  ForwardAnchor,
  MaterialFamilies,
  MaterialFamily,
} from '../../core/materialFamily';
import { MVPUniformManager, mvpBindingKey } from '../../core/MVPUniformManager';
import { RenderPipelineCache, RenderPipelineRequest } from '../../core/pipeline/PipelineCache';
import { PipelineFactory } from '../../core/pipeline/PipelineFactory';
import { createGltfVertexBufferLayout } from '../../core/pipeline/vertexLayouts';
import { PMXAnimationBufferManager } from '../../core/PMXAnimationBufferManager';
import { PMXMaterialProcessor } from '../../core/PMXMaterialProcessor';
import { WebGPUResourceManager } from '../../core/ResourceManager';
import { ShaderManager } from '../../core/shaders/ShaderManager';
import { getOrCreateShadingFrameBindGroupLayout } from '../../core/shadingResources';
import { GeometryCacheItem } from '../../core/types';
import { WebGPUContext } from '../../core/WebGPUContext';
import {
  buildDrawLists,
  DrawItem,
  isParticleDraw,
  ParticleDrawItem,
  TransparentDrawItem,
} from '../frame/DrawListBuilder';
import { InstanceStage } from '../instancing/InstanceStage';
import { ParticleStage } from '../particles/ParticleStage';
import { sceneSettings } from '../sceneSettings';
import type { AerialPerspectiveStage } from './AerialPerspectiveStage';
import type { FieldMediumStage } from './FieldMediumStage';
import { SceneColorAdjustmentStage } from './SceneColorAdjustmentStage';
import { SceneDepthResolvePass } from './SceneDepthResolvePass';
import { SkyStage } from './SkyStage';
import { GPUPassTimer } from '../../core/GPUPassTimer';
import { drawGeometryId } from '../../core/drawOwnership';
import { persistent } from '../../core/resourceGraph';

const NO_STAGE_DRAWS: FamilyStageDraws = new Map();

// GPU resources resolved once per frame during prepare, consumed by the synchronous encode.
interface FrameResources {
  pipelines: Map<string, GPURenderPipeline>;
  materials: Map<string, MaterialBindings>;
  pmxAnimations: Map<string, GPUBindGroup | undefined>; // keyed by pmxAssetId
}

// Last-bound state during encode; a bind is only re-issued when its identity key changes.
interface EncodeStateCache {
  pipelineKey?: string;
  materialKey?: string;
  geometryId?: string;
  mvpKey?: string;
  stencilRef?: number;
}

/**
 * The render targets and per-frame globals the pass reads. Closures rather than values: the
 * swapchain texture changes every frame, the depth texture is recreated on resize, and the
 * shading frame bind group (group 3) is rebuilt with the prepass depth texture. None of that is
 * expressible as a service — it is state this renderer owns and replaces.
 */
export interface ForwardPassTargets {
  getColorView(): GPUTextureView;
  getDepthView(): GPUTextureView;
  getShadingFrameBindGroup(): GPUBindGroup;
  /** The color attachment's texture, copied before the draws that read it */
  getSceneColorTexture(): GPUTexture;
  /**
   * Where that copy goes: the texture the shading frame group binds for the distortion shaders,
   * also the scene colour adjustment's source when it desaturates
   */
  getSceneColorCopyTexture(): GPUTexture;
}

/** The draw stages the forward pass encodes between its own walks. Renderer-private, not services. */
export interface ForwardPassStages {
  /** The material families' own stages (MaterialFamily.createForwardStage). */
  familyStages: ReadonlyMap<MaterialFamily, FamilyForwardStage>;
  particleStage: ParticleStage;
  instanceStage: InstanceStage;
  sceneColorAdjustmentStage: SceneColorAdjustmentStage;
  sceneDepthResolve: SceneDepthResolvePass;
  skyStage: SkyStage;
  aerialPerspective: AerialPerspectiveStage;
  fieldMedia: FieldMediumStage;
}

/**
 * Forward Pass
 *
 * The renderer's single render pass: forward shading — geometry and lighting are computed in
 * one pass writing directly to the swapchain color + depth attachments (as opposed to a
 * deferred G-buffer chain). A render pass is the unit that resolves and draws its own draw
 * lists into an encoder, so it owns all three steps: the attachment descriptors, the async
 * prepare phase (per-frame GPU-resource resolution, deduplicated per identity key), and the
 * fully synchronous encode phase (state-cached walk) — sorted opaque first, then back-to-front
 * transparent. Renderer-private orchestration wired by constructor, not a DI service.
 * Identity keys and ordering contract: docs/renderer-frame-contract.md.
 */
export class ForwardPass {
  @Inject(ServiceTokens.WEBGPU_DEVICE) private accessor device!: GPUDevice;
  @Inject(ServiceTokens.WEBGPU_CONTEXT) private accessor context!: WebGPUContext;
  @Inject(ServiceTokens.SHADER_MANAGER) private accessor shaderManager!: ShaderManager;
  @Inject(ServiceTokens.BIND_GROUP_MANAGER) private accessor bindGroupManager!: BindGroupManager;
  @Inject(ServiceTokens.PIPELINE_FACTORY) private accessor pipelineFactory!: PipelineFactory;
  @Inject(ServiceTokens.GPU_PASS_TIMER) private accessor gpuPassTimer!: GPUPassTimer;
  @Inject(ServiceTokens.GEOMETRY_MANAGER) private accessor geometryManager!: GeometryManager;
  @Inject(ServiceTokens.MVP_UNIFORM_MANAGER) private accessor mvpUniformManager!: MVPUniformManager;
  @Inject(ServiceTokens.MATERIAL_BINDER) private accessor materialBinder!: MaterialBinder;
  @Inject(ServiceTokens.PMX_MATERIAL_PROCESSOR)
  private accessor pmxMaterialProcessor!: PMXMaterialProcessor;
  @Inject(ServiceTokens.PMX_ANIMATION_BUFFER_MANAGER)
  private accessor pmxAnimationBufferManager!: PMXAnimationBufferManager;
  @Inject(ServiceTokens.RESOURCE_MANAGER) private accessor resourceManager!: WebGPUResourceManager;
  @Inject(ServiceTokens.MATERIAL_FAMILIES) private accessor families!: MaterialFamilies;

  private readonly depthOnlyPipelines = new RenderPipelineCache(() => this.device);

  constructor(
    private readonly stages: ForwardPassStages,
    private readonly targets: ForwardPassTargets,
  ) {}

  /**
   * Everything the pass resolves for these renderables and particle batches, built ahead of the
   * frame that first draws them: geometry, material bindings, and every pipeline of the main
   * walk and the stages, compiled off the frame (PipelineCompile 'async'). Shares the caches
   * the frame path reads, so that frame finds them all; touches no per-frame state.
   */
  async preload(frameData: FrameData): Promise<void> {
    const lists = buildDrawLists(frameData, this.families, { idleBatches: true });
    const compiling: Promise<unknown>[] = [];
    const bound = new Set<string>();
    const bind = async (source: MaterialSource) => {
      if (bound.has(source.materialKey)) return;
      bound.add(source.materialKey);
      await this.materialBinder.ensureMaterialBindings(source);
    };
    for (const item of lists.instanced) {
      compiling.push(this.stages.instanceStage.preload(item));
    }
    for (const item of [
      ...lists.opaque,
      ...lists.transparent,
      ...lists.distortion,
      ...lists.afterDistortion,
      ...lists.late,
    ]) {
      if (isParticleDraw(item)) {
        compiling.push(this.stages.particleStage.preload(item));
        await bind(particleMaterial(item.particle));
        continue;
      }
      const { renderable } = item;
      if (renderable.pmxAssetId) continue;
      compiling.push(
        item.colorWrite === false
          ? this.depthOnlyPipelines.compile(
              this.depthOnlyPipelineRequest(renderable, item.pipelineKey),
            )
          : this.pipelineFactory.createAutoPipeline(
              renderable.material,
              renderable.geometryData,
              undefined,
              'async',
            ),
      );
      this.geometryManager.drawGeometry(drawGeometryId(renderable), renderable.geometryData);
      await bind(renderable);
    }
    for (const [family, stage] of this.stages.familyStages) {
      compiling.push(stage.preload(lists.stages.get(family) ?? NO_STAGE_DRAWS));
    }
    compiling.push(
      this.stages.sceneColorAdjustmentStage.preload(),
      this.stages.sceneDepthResolve.preload(),
    );
    await Promise.all(compiling);
  }

  async execute(
    commandEncoder: GPUCommandEncoder,
    frameData: FrameData,
    options?: { deferLate?: boolean },
  ): Promise<(() => void) | undefined> {
    // Prepare phase (async): build the ordered draw lists and resolve every GPU resource up
    // front, so the encode phase below is fully synchronous — no await between beginRenderPass
    // and end.
    const { opaque, instanced, transparent, distortion, afterDistortion, late, stages } =
      buildDrawLists(frameData, this.families, { cull: frameData.config.enableFrustumCulling });
    const frame: FrameResources = {
      pipelines: new Map(),
      materials: new Map(),
      pmxAnimations: new Map(),
    };
    await this.prepare(opaque, frame, frameData);
    const instanceMaterials = new Map<string, GPUBindGroup>();
    for (const item of instanced) {
      instanceMaterials.set(
        item.batch.materialKey,
        this.stages.instanceStage.prepare(item, frameData),
      );
    }
    await this.prepare(transparent, frame, frameData);
    await this.prepare(distortion, frame, frameData);
    await this.prepare(afterDistortion, frame, frameData);
    await this.prepare(late, frame, frameData);
    for (const [family, stage] of this.stages.familyStages) {
      await stage.prepare(stages.get(family) ?? NO_STAGE_DRAWS);
    }
    const encodeStages = (anchor: ForwardAnchor, pass: GPURenderPassEncoder) => {
      for (const [family, stage] of this.stages.familyStages) {
        stage.encode(anchor, pass, stages.get(family) ?? NO_STAGE_DRAWS, frameData);
      }
    };

    const renderPass = commandEncoder.beginRenderPass({
      label: 'main_render_pass',
      timestampWrites: this.gpuPassTimer.timestampWrites(commandEncoder, 'forward'),
      colorAttachments: [
        {
          view: this.targets.getColorView(),
          clearValue: [...sceneSettings.clearColor, 1],
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: this.targets.getDepthView(),
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
        stencilClearValue: 0,
        stencilLoadOp: 'clear',
        stencilStoreOp: 'store',
      },
    });

    this.setFrameBindGroups(renderPass);

    // The family stages' pre-draws into the depth first (the opaque fur's strand coverage, which
    // its main draw in the opaque walk tests Equal against). Then opaque (state-sorted, eye group
    // before the rest — DrawLists.opaque) and the instance batches, then the family stages'
    // draws over the complete opaque depth (the HGRP outline hulls and the hair
    // around the brow and iris), then — in a second pass, once the scene depth holds the opaque depth —
    // transparent (back-to-front, the particle batches sorted in among the
    // blend meshes and drawn by the particle stage) on top of everything — the
    // overlay-shadow shells multiply over the iris and the forehead, gated by the stencil the
    // earlier walks left. Between the two, the effects' scene darkening scales what is there,
    // the characters excepted. The stages bind their own pipeline/groups and stencil reference,
    // so the transparent walk starts from a fresh state cache.
    encodeStages('beforeOpaque', renderPass);
    this.encode(renderPass, opaque, frameData, frame, {});
    this.stages.instanceStage.encode(
      renderPass,
      instanced,
      instanceMaterials,
      this.targets.getShadingFrameBindGroup(),
    );
    encodeStages('afterOpaque', renderPass);
    // Behind everything opaque, and darkened with the rest of the scene
    this.stages.skyStage.encode(
      renderPass,
      frameData.scene.camera,
      this.targets.getShadingFrameBindGroup(),
    );
    // The scene depth takes the whole opaque depth once the opaque walk is done, for what
    // reads it: the aerial perspective measures each surface's distance, a decal reconstructs
    // the surface it projects onto, a soft fade measures its gap to it. The aerial
    // perspective and the field media come before the scene darkening, like the sky, so they
    // need the depth there.
    const aerial = this.stages.aerialPerspective.active();
    const media = this.stages.fieldMedia.active();
    const overScene = aerial || media;
    let overOpaque = renderPass;
    if (overScene) {
      renderPass.end();
      this.stages.sceneDepthResolve.encode(commandEncoder);
      const shadingFrame = this.targets.getShadingFrameBindGroup();
      this.stages.fieldMedia.march(commandEncoder, shadingFrame);
      overOpaque = this.beginOverPass(
        commandEncoder,
        'over_opaque_pass',
        this.gpuPassTimer.timestampWrites(commandEncoder, 'overOpaque'),
      );
      if (aerial) this.stages.aerialPerspective.encode(overOpaque, shadingFrame);
      this.stages.fieldMedia.encode(overOpaque);
    }
    const adjustment = frameData.scene.colorAdjustment;
    const adjustmentStage = this.stages.sceneColorAdjustmentStage;
    const sceneColorCopy = this.targets.getSceneColorCopyTexture();
    if (adjustmentStage.readsSceneColor(adjustment)) {
      overOpaque.end();
      this.copySceneColor(commandEncoder);
      const adjustmentPass = this.beginOverPass(
        commandEncoder,
        'scene_color_adjustment_pass',
        this.gpuPassTimer.timestampWrites(commandEncoder, 'colorAdjustment'),
      );
      adjustmentStage.encode(adjustmentPass, adjustment, sceneColorCopy);
      adjustmentPass.end();
    } else {
      adjustmentStage.encode(overOpaque, adjustment, sceneColorCopy);
      overOpaque.end();
    }
    if (!overScene) this.stages.sceneDepthResolve.encode(commandEncoder);
    const transparentPass = this.beginOverPass(
      commandEncoder,
      'transparent_render_pass',
      this.gpuPassTimer.timestampWrites(commandEncoder, 'transparent'),
    );
    this.setFrameBindGroups(transparentPass);
    this.encode(transparentPass, transparent, frameData, frame, {});
    encodeStages('afterTransparent', transparentPass);

    const deferLate = Boolean(options?.deferLate && late.length > 0);
    const encodeDeferredLate = deferLate
      ? () => {
          const latePass = this.beginOverPass(commandEncoder, 'late_transparent_render_pass');
          this.setFrameBindGroups(latePass);
          this.encode(latePass, late, frameData, frame, {});
          latePass.end();
        }
      : undefined;

    if (distortion.length === 0) {
      this.encode(transparentPass, afterDistortion, frameData, frame, {});
      if (!deferLate) {
        this.encode(transparentPass, late, frameData, frame, {});
      }
      transparentPass.end();
      return encodeDeferredLate;
    }
    transparentPass.end();

    // The distortion pass: scene color copied once (_SceneColorTexture), then the
    // distortion objects draw over the live target while sampling the copy — so they never see
    // each other — then the transparents that asked to come after them, then the late walk. A copy cannot be taken
    // inside a render pass, hence the second pass over the same attachments.
    this.copySceneColor(commandEncoder);
    const distortionPass = this.beginOverPass(
      commandEncoder,
      'distortion_render_pass',
      this.gpuPassTimer.timestampWrites(commandEncoder, 'distortion'),
    );
    this.setFrameBindGroups(distortionPass);
    this.encode(distortionPass, distortion, frameData, frame, {});
    this.encode(distortionPass, afterDistortion, frameData, frame, {});
    if (!deferLate) {
      this.encode(distortionPass, late, frameData, frame, {});
    }
    distortionPass.end();
    return encodeDeferredLate;
  }

  private copySceneColor(commandEncoder: GPUCommandEncoder): void {
    const sceneColor = this.targets.getSceneColorTexture();
    commandEncoder.copyTextureToTexture(
      { texture: sceneColor },
      { texture: this.targets.getSceneColorCopyTexture() },
      [sceneColor.width, sceneColor.height],
    );
  }

  // A pass that continues the forward target: colour, depth and stencil loaded and kept
  private beginOverPass(
    commandEncoder: GPUCommandEncoder,
    label: string,
    timestampWrites?: GPURenderPassTimestampWrites,
  ): GPURenderPassEncoder {
    return commandEncoder.beginRenderPass({
      label,
      timestampWrites,
      colorAttachments: [{ view: this.targets.getColorView(), loadOp: 'load', storeOp: 'store' }],
      depthStencilAttachment: {
        view: this.targets.getDepthView(),
        depthLoadOp: 'load',
        depthStoreOp: 'store',
        stencilLoadOp: 'load',
        stencilStoreOp: 'store',
      },
    });
  }

  /**
   * Set common bind groups that are shared across all renderables
   * Always sets all fixed bind groups to avoid WebGPU errors
   */
  private setFrameBindGroups(renderPass: GPURenderPassEncoder): void {
    // Group 0: Time bind group (always required)
    const timeBindGroup = this.resourceManager.getBindGroupResource('timeBindGroup');
    if (!timeBindGroup) {
      throw new Error('Time bind group not found');
    }
    renderPass.setBindGroup(0, timeBindGroup.bindGroup);

    // Group 1: MVP bind group is set per draw instance during encode.
    // Groups 2 and 3: set per material during encode based on material family
    // - PMX materials: Group 2 = PMX material + textures, Group 3 = animation data
    // - Regular materials: Group 2 = textures, Group 3 = material
  }

  /**
   * Prepare phase: resolve pipeline, geometry, and material bind groups for every draw item.
   * All async work lives here; per-key resources are resolved once per frame via `frame`.
   */
  private async prepare(
    items: TransparentDrawItem[],
    frame: FrameResources,
    frameData: FrameData,
  ): Promise<void> {
    for (const item of items) {
      if (isParticleDraw(item)) {
        this.stages.particleStage.prepare(item, frameData);
        await this.prepareMaterial(particleMaterial(item.particle), frame);
        continue;
      }
      const { renderable } = item;

      // PMX renderables carry the entity's component material at this point: the pipeline key
      // was derived from it in buildDrawLists, so the pipeline must be created from it too
      // (same order as the previous group-based flow; the processed PMX material only provides
      // bind groups below).
      let pipeline = frame.pipelines.get(item.pipelineKey);
      if (!pipeline) {
        pipeline =
          item.colorWrite === false
            ? this.depthOnlyPipelines.get(
                this.depthOnlyPipelineRequest(renderable, item.pipelineKey),
              )
            : await this.pipelineFactory.createAutoPipeline(
                renderable.material,
                renderable.geometryData,
              );
        frame.pipelines.set(item.pipelineKey, pipeline);
      }
      item.pipeline = pipeline;

      if (renderable.pmxAssetId && renderable.pmxComponent) {
        const materialIndex = renderable.materialIndex || 0;
        item.geometry = this.getOrCreatePMXGeometry(renderable, materialIndex);

        // Animation buffers are per PMX asset, shared by all of its material draws
        if (!frame.pmxAnimations.has(renderable.pmxAssetId)) {
          frame.pmxAnimations.set(
            renderable.pmxAssetId,
            await this.preparePMXAnimation(renderable),
          );
        }

        if (!frame.materials.has(renderable.materialKey)) {
          const assetDescriptor = renderable.pmxComponent.resolveAsset<'pmx_material'>();
          if (!assetDescriptor) {
            throw new Error('PMX asset not found');
          }
          const pmxMaterial = await this.pmxMaterialProcessor.createPMXMaterial(
            renderable.materialKey,
            { assetDescriptor, materialIndex },
          );
          frame.materials.set(renderable.materialKey, {
            group2: pmxMaterial?.bindGroup,
            group3: frame.pmxAnimations.get(renderable.pmxAssetId),
          });
        }
      } else {
        item.geometry = this.geometryManager.drawGeometry(
          drawGeometryId(renderable),
          renderable.geometryData,
        );

        await this.prepareMaterial(renderable, frame);
      }
    }
  }

  /** The material bind groups of a non-PMX draw, once per materialKey per frame. */
  private async prepareMaterial(source: MaterialSource, frame: FrameResources): Promise<void> {
    if (frame.materials.has(source.materialKey)) {
      return;
    }
    const bindings = await this.materialBinder.ensureMaterialBindings(source);
    // Group 3 of a material family's and a glTF material's pipelines is pass-level state (the
    // shading frame: scene lighting, prepass depth), so the pass completes the binding plan
    // here — the encode walk below binds whatever prepare resolved, with no per-family knowledge.
    if (source.material.materialType === 'gltf' || this.families.of(source.material.materialType)) {
      bindings.group3 = this.targets.getShadingFrameBindGroup();
    }
    frame.materials.set(source.materialKey, bindings);
  }

  /**
   * Encode phase: fully synchronous state-cached walk over one ordered draw list.
   */
  private encode(
    renderPass: GPURenderPassEncoder,
    items: TransparentDrawItem[],
    frameData: FrameData,
    frame: FrameResources,
    cache: EncodeStateCache,
  ): void {
    for (const item of items) {
      if (isParticleDraw(item)) {
        this.encodeParticle(renderPass, item, frame, cache);
        continue;
      }
      const renderable = item.renderable;
      const geometry = item.geometry!;

      if (item.pipelineKey !== cache.pipelineKey) {
        renderPass.setPipeline(item.pipeline!);
        cache.pipelineKey = item.pipelineKey;
      }

      // The stencil reference is pass state, not pipeline state: the HGRP stencil groups
      // (the HGRP family, hgrpStencilRef) share one stamping pipeline and differ only here.
      if (item.stencilRef !== undefined && item.stencilRef !== cache.stencilRef) {
        renderPass.setStencilReference(item.stencilRef);
        cache.stencilRef = item.stencilRef;
      }

      this.bindMaterial(renderPass, renderable.materialKey, frame, cache);

      if (renderable.geometryId !== cache.geometryId) {
        renderPass.setVertexBuffer(0, geometry.vertexBuffer);
        renderPass.setIndexBuffer(geometry.indexBuffer, geometry.indexFormat);
        cache.geometryId = renderable.geometryId;
      }

      // uniformKey contract: equal key ⇒ identical matrices, so write and bind skip together
      const mvpKey = mvpBindingKey(renderable, geometry);
      if (mvpKey !== cache.mvpKey) {
        const mvpBindGroup = this.mvpUniformManager.updateMVPUniforms(
          renderable,
          geometry,
          frameData,
        );
        renderPass.setBindGroup(1, mvpBindGroup);
        cache.mvpKey = mvpKey;
      }

      renderPass.drawIndexed(geometry.indexCount);
    }
  }

  private depthOnlyPipelineRequest(
    renderable: RenderData,
    pipelineKey: string,
  ): RenderPipelineRequest {
    return {
      key: pipelineKey,
      describe: () => {
        const family = this.families.of(renderable.material.materialType);
        if (!family) {
          throw new Error(
            `Depth-only forward draw (${pipelineKey}) requires a registered material family`,
          );
        }
        const timeLayout = this.bindGroupManager.getBindGroupLayout('timeBindGroupLayout');
        const mvpLayout = this.bindGroupManager.getBindGroupLayout('mvpBindGroupLayout');
        if (!timeLayout || !mvpLayout) {
          throw new Error('Time/MVP bind group layouts not found for depth-only forward pipeline');
        }
        const shaderId = renderable.material.customShaderId ?? '';
        const facts = family.pipelineFacts(renderable.material);
        const shaderModule = this.shaderManager.getShaderModule(shaderId);
        return {
          label: `depth_only_pipeline_${pipelineKey}`,
          layout: this.device.createPipelineLayout({
            label: `depth_only_pipeline_layout_${pipelineKey}`,
            bindGroupLayouts: [
              timeLayout,
              mvpLayout,
              family.materialLayout(shaderId),
              getOrCreateShadingFrameBindGroupLayout(this.bindGroupManager),
            ],
          }),
          vertex: {
            module: shaderModule,
            entryPoint: 'vs_main',
            buffers: [createGltfVertexBufferLayout()],
          },
          fragment: {
            module: shaderModule,
            entryPoint: 'fs_main',
            targets: [{ format: this.context.getSceneColorFormat(), writeMask: 0 }],
          },
          primitive: {
            topology: 'triangle-list',
            cullMode: materialFaceCulling(renderable.material),
            frontFace: 'ccw',
          },
          depthStencil: {
            format: this.context.getDepthStencilFormat(),
            depthWriteEnabled: facts.depthWrite,
            depthCompare: facts.depthCompare,
            ...family.stencilState(facts.stencil),
          },
        };
      },
    };
  }

  private bindMaterial(
    renderPass: GPURenderPassEncoder,
    materialKey: string,
    frame: FrameResources,
    cache: EncodeStateCache,
  ): void {
    if (materialKey === cache.materialKey) {
      return;
    }
    const bindings = frame.materials.get(materialKey);
    if (bindings?.group2) {
      renderPass.setBindGroup(2, bindings.group2);
    }
    if (bindings?.group3) {
      renderPass.setBindGroup(3, bindings.group3);
    }
    cache.materialKey = materialKey;
  }

  /**
   * One particle batch inside the transparent walk. The material groups go through the walk's
   * cache (a run of batches or meshes sharing a material binds it once); the stage binds the
   * rest, so the cached pipeline, geometry and group-1 keys are void afterwards.
   */
  private encodeParticle(
    renderPass: GPURenderPassEncoder,
    item: ParticleDrawItem,
    frame: FrameResources,
    cache: EncodeStateCache,
  ): void {
    this.bindMaterial(renderPass, item.particle.materialKey, frame, cache);
    if (item.stencilRef !== undefined && item.stencilRef !== cache.stencilRef) {
      renderPass.setStencilReference(item.stencilRef);
      cache.stencilRef = item.stencilRef;
    }
    this.stages.particleStage.encode(renderPass, item);
    cache.pipelineKey = undefined;
    cache.geometryId = undefined;
    cache.mvpKey = undefined;
  }

  /**
   * Get or create geometry for PMX model from asset data.
   * PMX-specific resolution lives as pass privates until a second pass needs it shared.
   */
  private getOrCreatePMXGeometry(
    renderable: RenderData,
    materialIndex: number = 0,
  ): GeometryCacheItem {
    const { pmxAssetId, pmxComponent } = renderable;

    if (!pmxAssetId || !pmxComponent) {
      throw new Error('PMX asset ID or component not provided');
    }

    // Create a unique geometry ID for this material
    const geometryId = `${pmxAssetId}_material_geometry_${materialIndex}`;

    // Get asset data from registry
    const assetDescriptor = pmxComponent.resolveAsset();
    if (!assetDescriptor) {
      throw new Error(`PMX asset not found: ${pmxAssetId}`);
    }

    // Get PMX model data from asset descriptor
    const pmxModel = assetDescriptor.rawData as PMXModel;
    if (!pmxModel || !pmxModel.materials || !pmxModel.faces) {
      throw new Error('PMX model data not available');
    }

    // Create geometry for this specific material
    const geometry = this.geometryManager.createPMXGeometry(
      persistent(geometryId),
      pmxModel,
      materialIndex,
    );

    if (!geometry) {
      throw new Error('Failed to create PMX geometry for material');
    }

    return geometry;
  }

  /**
   * Ensure PMX animation buffers exist and hold this frame's data; returns the animation
   * bind group (group 3). Buffers are keyed per PMX asset.
   */
  private async preparePMXAnimation(renderable: RenderData): Promise<GPUBindGroup | undefined> {
    if (!renderable.pmxAssetId) return undefined;

    // Get or create animation buffers for this PMX model
    const pmxComponent = renderable.pmxComponent;
    if (!pmxComponent) return undefined;

    const assetDescriptor = pmxComponent.resolveAsset();
    if (!assetDescriptor) return undefined;

    const pmxModel = assetDescriptor.rawData as PMXModel; // PMXModel type
    if (!pmxModel) return undefined;

    // Get bone count, vertex count, and morph count from PMX model
    const boneCount = pmxModel.bones?.length || 0;
    const vertexCount = pmxModel.vertices?.length || 0;
    const morphCount = renderable.morphCount || pmxModel.morphs?.length || 0;

    // Get or create animation buffers
    const animationBuffers = this.pmxAnimationBufferManager.getOrCreateAnimationBuffers(
      renderable.pmxAssetId,
      boneCount,
      vertexCount,
      morphCount,
    );

    // Update animation data if needed
    this.updatePMXAnimationData(renderable);

    return animationBuffers.animationBindGroup;
  }

  /**
   * Update PMX animation data for a specific model
   */
  private updatePMXAnimationData(renderable: RenderData): void {
    const { pmxAssetId, boneMatrices, morphWeights, morphCount = 64 } = renderable;
    if (!pmxAssetId) return;

    // Update buffers
    if (boneMatrices) {
      this.pmxAnimationBufferManager.updateBoneMatrices(pmxAssetId, boneMatrices);
    }
    if (morphWeights) {
      this.pmxAnimationBufferManager.updateMorphWeights(pmxAssetId, morphCount, morphWeights);
    }

    // Only update morph data if it's provided (it's static and large)
    // if (morphData) {
    //   this.pmxAnimationBufferManager.updateMorphData(pmxAssetId, morphData);
    // }
  }
}

// A batch's material is an effect library material, shared by every instance of the effect:
// it belongs to no one batch's entity, so the source names no owner (MaterialSource)
function particleMaterial(batch: ParticleBatch): MaterialSource {
  return { material: batch.material, materialKey: batch.materialKey };
}
