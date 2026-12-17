import { mat4 } from 'gl-matrix';
import { COMPRESSED_TEXTURE_FEATURES, compressedTextureTarget } from '../../assets/ktx2/types';
import { notifyFramePresented } from '../../frame/presented';
import { CameraData, FrameData, RenderData, SceneScreenMaterial } from '../../frame/types';
import { GeometryData } from '../../geometry/GeometryFactory';
import { createGltfScreenGrid } from '../../geometry/gltfGrid';
import { RectArea } from '../../types/base';
import { MVPUniformManager, TimeManager, WebGPUContext, WebGPUResourceManager } from '../core';
import { drawGeometryId } from '../core/drawOwnership';
import { BindGroupManager } from '../core/BindGroupManager';
import { BufferManager } from '../core/BufferManager';
import { DIContainer, Inject, ServiceTokens, validateDependencies } from '../core/decorators';
import type {
  FamilyForwardStage,
  MaterialFamilies,
  MaterialFamily,
  RendererExtensions,
} from '../core/materialFamily';
import { initializeRendererServices, provideRendererServices } from '../core/services';
import { GeometryManager } from '../core/GeometryManager';
import { GPUPassTimer } from '../core/GPUPassTimer';
import { GPUResourceCoordinator } from '../core/GPUResourceCoordinator';
import {
  SCENE_LIGHT_BYTE_SIZE,
  SCENE_LIGHT_CAPACITY,
  SCENE_LIGHT_FLOATS,
  packSceneLights,
} from './sceneLights';
import {
  MATERIAL_DEBUG_VIEW_BYTE_SIZE,
  SCENE_LIGHTING_BYTE_SIZE,
  activeDebugView,
  collectSortedScreenMaterials,
  packMaterialDebugView,
  packSceneLighting,
  sceneSettings,
} from './sceneSettings';
import { MaterialBinder } from '../core/MaterialBinder';
import { MaterialManager } from '../core/MaterialManager';
import { PipelineFactory } from '../core/pipeline/PipelineFactory';
import { PipelineManager } from '../core/pipeline/PipelineManager';
import { generateSemanticPipelineKey } from '../core/pipeline/types';
import { PMXAnimationBufferManager } from '../core/PMXAnimationBufferManager';
import { PMXMaterialProcessor } from '../core/PMXMaterialProcessor';
import { SHADER_PARAMS_BINDING } from '../core/shaders/params';
import { ShaderManager } from '../core/shaders/ShaderManager';
import {
  createEmptyShaderParamsBuffer,
  MATERIAL_BIND_GROUP_LAYOUT_ENTRIES,
  MATERIAL_BIND_GROUP_LAYOUT_ID,
} from '../core/standardMaterialLayout';
import { ShadingParamsManager } from '../core/ShadingParamsManager';
import { TextureManager } from '../core/TextureManager';
import { BindGroupLayoutVisibility, BufferType } from '../core/types';
import type { GlobalUniforms } from '../types';
import { BlitPass } from './passes/BlitPass';
import { BloomPass } from './passes/BloomPass';
import { CutsceneEffectPass } from './passes/CutsceneEffectPass';
import { DebugViewPass } from './passes/DebugViewPass';
import { DofPass } from './passes/DofPass';
import { CharacterShadowPass } from './passes/CharacterShadowPass';
import { SceneShadowPass } from './passes/SceneShadowPass';
import { ClothStage } from './compute/cloth/ClothStage';
import { CullView, InstanceCullStage } from './compute/cull/InstanceCullStage';
import { FactoryStage } from './compute/factory/FactoryStage';
import { FieldStage } from './compute/fields/FieldStage';
import { ComputePass } from './compute/ComputePass';
import { EnvironmentBakePass } from './passes/EnvironmentBakePass';
import { SharpenPass, sharpenSettings } from './passes/SharpenPass';
import { UpscalePass } from './passes/UpscalePass';
import {
  CHARACTER_RAIN_TEXTURE_LAYERS,
  type CharacterRainTextures,
  sceneWeather,
} from './sceneWeather';
import { DepthPrepass } from './passes/DepthPrepass';
import { EntityVfxResolver } from './frame/EntityVfxResolver';
import { assetRoot, entityRoot, persistent } from '../core/resourceGraph';
import { AssetLoader } from '../core/AssetLoader';
import { assetRegistry } from '../core/AssetRegistry';
import { SceneColorAdjustmentStage } from './passes/SceneColorAdjustmentStage';
import { AerialPerspectiveStage } from './passes/AerialPerspectiveStage';
import { CloudNoise } from './passes/CloudNoise';
import { FieldMediumStage } from './passes/FieldMediumStage';
import { CloudStage } from './passes/CloudStage';
import { SkyStage } from './passes/SkyStage';
import { SceneDepthResolvePass } from './passes/SceneDepthResolvePass';
import { ForwardPass } from './passes/ForwardPass';
import { FXAAPass } from './passes/FXAAPass';
import { InstanceStage } from './instancing/InstanceStage';
import { ParticleStage } from './particles/ParticleStage';
import { TAAPass, taaFrameIndex, taaJitterPixels } from './passes/TAAPass';
import { TonemapPass } from './passes/TonemapPass';
import {
  BindGroup,
  ContextConfig,
  IWebGPURenderer,
  RenderPass,
  RenderPassDescriptor,
  RenderPipeline,
} from './types/IWebGPURenderer';
import { getOrCreateShadingFrameBindGroupLayout } from '../core/shadingResources';

/** The frame's pass chain, in execution order. */
interface FramePasses {
  computePass: ComputePass;
  environmentBakePass: EnvironmentBakePass;
  aerialPerspective: AerialPerspectiveStage;
  clouds: CloudStage;
  fieldMedia: FieldMediumStage;
  sharpenPass: SharpenPass;
  upscalePass: UpscalePass;
  characterShadowPass: CharacterShadowPass;
  sceneShadowPass: SceneShadowPass;
  depthPrepass: DepthPrepass;
  forwardPass: ForwardPass;
  dofPass: DofPass;
  cutsceneEffectPass: CutsceneEffectPass;
  bloomPass: BloomPass;
  tonemapPass: TonemapPass;
  taaPass: TAAPass;
  fxaaPass: FXAAPass;
  debugViewPass: DebugViewPass;
  blitPass: BlitPass;
}

// The key light's shadow maps, one layer each (lighting/character_shadow.wgsl and
// lighting/scene_shadow.wgsl index them): the characters' self-shadow (CharacterShadowPass) and
// the scene's (SceneShadowPass). Square and canvas-independent: a map's resolution is its light
// volume's.
const KEY_LIGHT_SHADOW_MAP_SIZE = 2048;
const KEY_LIGHT_SHADOW_FORMAT: GPUTextureFormat = 'depth32float';
const CHARACTER_SHADOW_LAYER = 0;
const SCENE_SHADOW_LAYER = 1;

/** The render targets whose size follows the canvas; recreated as a set on resize. */
interface SizedTextures {
  depth: GPUTexture;
  /** The shading frame group's `scene_depth`: the depth prepass's (the characters' opaque surfaces,
   *  read by their rim and outline) until the forward pass replaces it with the whole opaque
   *  depth before its transparent walk (SceneDepthResolvePass) */
  sceneDepth: GPUTexture;
  /** Encoded LDR tonemap output, consumed by the FXAA pass */
  ldr: GPUTexture;
  /** HDR scene-color target: the forward pass renders here, the tonemap pass resolves it to
   *  the swapchain (format authority: WebGPUContext.getSceneColorFormat) */
  sceneColor: GPUTexture;
  /** `_SceneColorTexture`: scene color copied before the draws that sample it — the
   *  desaturating scene colour adjustment before the transparents, then the distortion objects
   *  after the transparent walk */
  sceneColorCopy: GPUTexture;
}

/**
 * WebGPU Renderer
 *
 * Responsibilities:
 * - WebGPU Device and context management
 * - GPU resource lifecycle management
 * - Implementation of specific rendering logic
 * - Management of render pipelines and shaders
 */
export class WebGPURenderer implements IWebGPURenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly context: WebGPUContext;
  private aspectRatio = 1;

  private readonly viewport: RectArea;
  private frameCount = 0;

  private readonly diContainer: DIContainer;

  // resource managers
  @Inject(ServiceTokens.BUFFER_MANAGER) private accessor bufferManager!: BufferManager;
  @Inject(ServiceTokens.SHADER_MANAGER) private accessor shaderManager!: ShaderManager;
  @Inject(ServiceTokens.TEXTURE_MANAGER) private accessor textureManager!: TextureManager;
  @Inject(ServiceTokens.RESOURCE_MANAGER) private accessor resourceManager!: WebGPUResourceManager;
  @Inject(ServiceTokens.GPU_RESOURCE_COORDINATOR)
  private accessor gpuResourceCoordinator!: GPUResourceCoordinator;
  @Inject(ServiceTokens.TIME_MANAGER) private accessor timeManager!: TimeManager;
  @Inject(ServiceTokens.MVP_UNIFORM_MANAGER) private accessor mvpUniformManager!: MVPUniformManager;
  @Inject(ServiceTokens.GEOMETRY_MANAGER) private accessor geometryManager!: GeometryManager;
  @Inject(ServiceTokens.MATERIAL_MANAGER) private accessor materialManager!: MaterialManager;
  @Inject(ServiceTokens.PIPELINE_MANAGER) private accessor pipelineManager!: PipelineManager;
  @Inject(ServiceTokens.BIND_GROUP_MANAGER) private accessor bindGroupManager!: BindGroupManager;
  @Inject(ServiceTokens.PIPELINE_FACTORY) private accessor pipelineFactory!: PipelineFactory;
  @Inject(ServiceTokens.PMX_MATERIAL_PROCESSOR)
  private accessor pmxMaterialProcessor!: PMXMaterialProcessor;
  @Inject(ServiceTokens.PMX_ANIMATION_BUFFER_MANAGER)
  private accessor pmxAnimationBufferManager!: PMXAnimationBufferManager;
  @Inject(ServiceTokens.SHADING_PARAMS_MANAGER)
  private accessor shadingParamsManager!: ShadingParamsManager;
  @Inject(ServiceTokens.MATERIAL_BINDER) private accessor materialBinder!: MaterialBinder;
  @Inject(ServiceTokens.GPU_PASS_TIMER) private accessor gpuPassTimer!: GPUPassTimer;
  @Inject(ServiceTokens.MATERIAL_FAMILIES) private accessor materialFamilies!: MaterialFamilies;

  // frame orchestration (renderer-private, constructor-wired)
  private readonly computePass: ComputePass;
  private readonly environmentBakePass: EnvironmentBakePass;
  private readonly aerialPerspective: AerialPerspectiveStage;
  private readonly clouds: CloudStage;
  private readonly fieldMedia: FieldMediumStage;
  private readonly sharpenPass: SharpenPass;
  private readonly upscalePass: UpscalePass;
  private readonly characterShadowPass: CharacterShadowPass;
  private readonly sceneShadowPass: SceneShadowPass;
  private readonly depthPrepass: DepthPrepass;
  private readonly entityVfxResolver: EntityVfxResolver;
  // The frame and the preloads encoding now: GPU resources are released only while there are
  // none, since any of them may hold one (preloads run beside the frames)
  private encoding = 0;
  private framePending = false;
  private readonly stopAssetEvictions: () => void;
  private readonly forwardPass: ForwardPass;
  private readonly dofPass: DofPass;
  private readonly cutsceneEffectPass: CutsceneEffectPass;
  private readonly bloomPass: BloomPass;
  private readonly tonemapPass: TonemapPass;
  private readonly taaPass: TAAPass;
  private readonly fxaaPass: FXAAPass;
  private readonly debugViewPass: DebugViewPass;
  private readonly blitPass: BlitPass;
  // Per-frame shading globals (group 3): rebuilt when the scene depth texture is recreated
  private shadingFrameBindGroup?: GPUBindGroup;
  private shadingFrameBindGroupTargets?: SizedTextures;
  private shadingFrameBindGroupWeather?: readonly [GPUTexture, GPUTexture];
  // SceneLighting uniform (group 3 binding 1), rewritten from sceneSettings every frame
  private sceneLightingBuffer?: GPUBuffer;
  private readonly sceneLightingData = new Float32Array(SCENE_LIGHTING_BYTE_SIZE / 4);
  // Material debug view selector (group 3 binding 2)
  private debugViewBuffer?: GPUBuffer;
  private readonly debugViewData = new Float32Array(MATERIAL_DEBUG_VIEW_BYTE_SIZE / 4);
  // Punctual lights (group 3 binding 3): the frame's lights a material family takes
  // (packSceneLights), rewritten every frame; the count travels in the SceneLighting uniform
  private punctualLightBuffer?: GPUBuffer;
  private readonly punctualLightData = new Float32Array(SCENE_LIGHT_CAPACITY * SCENE_LIGHT_FLOATS);
  // The key light's shadow maps (group 3 binding 4), written by CharacterShadowPass and
  // SceneShadowPass
  private keyLightShadowMaps?: GPUTexture;
  private characterShadowSampler?: GPUSampler;
  private sceneColorSampler?: GPUSampler;
  // Character rain textures (group 3 binding 11), built from sceneWeather.rainTextures: the
  // images they hold (undefined: the neutral layers)
  private characterRainTexture?: GPUTexture;
  private characterRainSource?: CharacterRainTextures;
  private characterRainSampler?: GPUSampler;
  // Character snow texture (group 3 binding 13), built from sceneWeather.snowTexture
  private characterSnowTexture?: GPUTexture;
  private characterSnowSource?: ImageData;

  // The render targets whose size follows the canvas. They are grouped because they share one
  // lifetime: every one of them is recreated together on resize, and nothing recreates one
  // alone — a fact the type now carries instead of four comments saying "same lifetime rules".
  private sizedTextures: SizedTextures;
  // Render pixels per canvas pixel (setRenderScale)
  private renderScale = 1;

  private get device(): GPUDevice {
    return this.context.getDevice();
  }

  /**
   * Build a fully initialized renderer.
   *
   * The async work — requesting the adapter/device and letting the managers load their own
   * assets — happens here, around a synchronous constructor that assigns every field. That is
   * the whole reason this factory exists: a constructor cannot await, so the previous
   * `new` + `await init(canvas)` shape left the object half-built between the two calls and
   * every field had to be declared with a definite-assignment assertion. Here there is no
   * observable half-built state and the fields are simply `readonly`.
   */
  static async create(
    rootElement: HTMLElement,
    name: string,
    canvas: HTMLCanvasElement,
    extensions: RendererExtensions = {},
  ): Promise<WebGPURenderer> {
    const context = new WebGPUContext();
    await context.initialize(canvas, {
      powerPreference: 'high-performance',
      requiredFeatures: ['timestamp-query'],
      optionalFeatures: COMPRESSED_TEXTURE_FEATURES,
      requiredLimits: {
        maxStorageBufferBindingSize: 1024 * 1024 * 64, // 64MB
        maxComputeWorkgroupStorageSize: 32768,
      },
    });
    AssetLoader.compressedTextureTarget = compressedTextureTarget(context.getDevice().features);

    const renderer = new WebGPURenderer(rootElement, name, canvas, context, extensions);

    // After construction, not during provideRendererServices: an @Inject declaration is
    // recorded when its owner is constructed, and the passes are constructed by the
    // constructor — validating any earlier would silently skip every one of them.
    validateDependencies();

    // Managers that load their own GPU assets. They are already constructed and registered;
    // this is initialization of the services, not of the renderer's fields.
    await initializeRendererServices();

    console.log('Initialized WebGPU managers with DI container');
    return renderer;
  }

  private constructor(
    protected rootElement: HTMLElement,
    private name: string,
    canvas: HTMLCanvasElement,
    context: WebGPUContext,
    extensions: RendererExtensions,
  ) {
    const width = rootElement.clientWidth;
    const height = rootElement.clientHeight;
    const dpr = this.getDPR();
    this.viewport = [0, 0, width * dpr, height * dpr];
    this.aspectRatio = width / height;
    this.canvas = canvas;
    this.context = context;

    // Pass the already initialized context so every service shares one device instance
    this.diContainer = provideRendererServices(context.getDevice(), context, extensions);

    // The services themselves are constructed and registered by provideRendererServices
    // above; the @Inject fields on this class resolve them on access. The renderer used to
    // `new` them here as well, which quietly produced a second, unregistered set: injection
    // saw the container's copy while create() initialised the renderer's own.

    this.entityVfxResolver = new EntityVfxResolver(
      {
        has: (url) => !!assetRegistry.getAssetDescriptor(url)?.rawData,
        load: (url) => AssetLoader.loadTextureFromURL(url, url),
      },
      this.resourceManager.graph,
      this.materialFamilies,
    );
    // An evicted asset's GPU copies go with it
    this.stopAssetEvictions = assetRegistry.onEvicted((assetId) =>
      this.resourceManager.graph.release(assetRoot(assetId)),
    );

    this.ensureEssentialResources();
    this.sizedTextures = this.createSizedTextures();
    // Seeded so the FXAA input is a real texture before the first frame rebinds it

    const passes = this.createPasses();
    this.computePass = passes.computePass;
    this.environmentBakePass = passes.environmentBakePass;
    this.aerialPerspective = passes.aerialPerspective;
    this.clouds = passes.clouds;
    this.fieldMedia = passes.fieldMedia;
    this.sharpenPass = passes.sharpenPass;
    this.upscalePass = passes.upscalePass;
    this.characterShadowPass = passes.characterShadowPass;
    this.sceneShadowPass = passes.sceneShadowPass;
    this.depthPrepass = passes.depthPrepass;
    this.forwardPass = passes.forwardPass;
    this.dofPass = passes.dofPass;
    this.cutsceneEffectPass = passes.cutsceneEffectPass;
    this.bloomPass = passes.bloomPass;
    this.tonemapPass = passes.tonemapPass;
    this.debugViewPass = passes.debugViewPass;
    this.taaPass = passes.taaPass;
    this.fxaaPass = passes.fxaaPass;
    this.blitPass = passes.blitPass;
  }

  destroy(): void {
    this.stopAssetEvictions();
    // Clean up all managers
    if (this.diContainer) {
      this.diContainer.clear();
    }

    console.log('WebGPURenderer destroyed');
  }
  getContext(): GPUCanvasContext {
    return this.context.getContext();
  }
  getAdapter(): GPUAdapter {
    return this.context.getAdapter();
  }

  private getDPR(): number {
    return window.devicePixelRatio;
  }

  beginFrame(frame: GlobalUniforms): void {
    // Update time manager
    this.timeManager.updateTime(frame, sceneSettings.shaderClock);
  }
  endFrame(): void {
    // Increment frame counter
    this.frameCount++;
  }

  beginRenderPass(descriptor: RenderPassDescriptor): RenderPass {
    throw new Error('Method not implemented.');
  }
  setRenderPipeline(pipeline: RenderPipeline): void {
    throw new Error('Method not implemented.');
  }
  setBindGroup(index: number, bindGroup: BindGroup): void {
    throw new Error('Method not implemented.');
  }

  setVertexBuffer(slot: number, buffer: GPUBuffer, offset?: number, size?: number): void {
    throw new Error('Method not implemented.');
  }
  setIndexBuffer(buffer: GPUBuffer, format: GPUIndexFormat, offset?: number, size?: number): void {
    throw new Error('Method not implemented.');
  }
  submit(): void {
    throw new Error('Method not implemented.');
  }
  getRenderStats(): {
    frameTime: number;
    drawCalls: number;
    triangles: number;
    memoryUsage: { buffers: number; textures: number; total: number };
  } {
    const buffers = this.bufferManager.getMemoryUsage().active;

    return {
      frameTime: 0, // TODO: implement frame time tracking
      drawCalls: 0,
      triangles: 0,
      memoryUsage: {
        buffers,
        textures: 0, // TODO: implement texture memory tracking
        total: buffers,
      },
    };
  }

  /**
   * Construct the frame's pass objects. Renderer-private orchestration wired here rather
   * than resolved from the container: the attachment getters below close over render
   * targets this object owns and recreates on resize, which is not something a service
   * registry can express.
   *
   * Pure, like createSizedTextures: it returns the passes so the constructor can assign them
   * directly and keep them `readonly`.
   */
  private createPasses(): FramePasses {
    // Every service these passes use they now inject themselves; what is passed in is what a
    // container cannot provide — the render targets this renderer owns and recreates, reached
    // through closures so a resize is invisible to the pass.
    const stageGlobals = { getFrameBindGroup: () => this.getShadingFrameBindGroup() };
    // Shared with the scene shadow, which draws the same batches' instance buffers first
    const instanceStage = new InstanceStage();
    const familyStages = new Map<MaterialFamily, FamilyForwardStage>();
    for (const family of this.materialFamilies.all) {
      const stage = family.createForwardStage?.(stageGlobals);
      if (stage) familyStages.set(family, stage);
    }

    const environmentBakePass = new EnvironmentBakePass();
    const aerialPerspective = new AerialPerspectiveStage(environmentBakePass);
    const cloudNoise = new CloudNoise();
    const clouds = new CloudStage(environmentBakePass, aerialPerspective, cloudNoise);
    const fieldStage = new FieldStage();
    const fieldMedia = new FieldMediumStage(fieldStage, cloudNoise);
    const forwardPass = new ForwardPass(
      {
        familyStages,
        particleStage: new ParticleStage(),
        instanceStage,
        sceneColorAdjustmentStage: new SceneColorAdjustmentStage(),
        skyStage: new SkyStage(environmentBakePass, clouds),
        aerialPerspective,
        fieldMedia,
        sceneDepthResolve: new SceneDepthResolvePass({
          getForwardDepthTexture: () => this.sizedTextures.depth,
          getSceneDepthView: () => this.sizedTextures.sceneDepth.createView(),
        }),
      },
      {
        getColorView: () => this.sizedTextures.sceneColor.createView(),
        getDepthView: () => this.sizedTextures.depth.createView(),
        getShadingFrameBindGroup: () => this.getShadingFrameBindGroup(),
        getSceneColorTexture: () => this.sizedTextures.sceneColor,
        getSceneColorCopyTexture: () => this.sizedTextures.sceneColorCopy,
      },
    );
    const depthPrepass = new DepthPrepass({
      getDepthView: () => this.sizedTextures.sceneDepth.createView(),
    });
    // Not a sized target: the shadow map's resolution is the volume's, not the canvas's
    const characterShadowPass = new CharacterShadowPass({
      getShadowView: () => this.getKeyLightShadowLayer(CHARACTER_SHADOW_LAYER),
      getShadowMapSize: () => KEY_LIGHT_SHADOW_MAP_SIZE,
      getShadowFormat: () => KEY_LIGHT_SHADOW_FORMAT,
    });
    const sceneShadowPass = new SceneShadowPass(
      {
        getShadowView: () => this.getKeyLightShadowLayer(SCENE_SHADOW_LAYER),
        getShadowMapSize: () => KEY_LIGHT_SHADOW_MAP_SIZE,
        getShadowFormat: () => KEY_LIGHT_SHADOW_FORMAT,
      },
      instanceStage,
    );
    const dofPass = new DofPass(this.context.getSceneColorFormat(), {
      getSceneColorTexture: () => this.sizedTextures.sceneColor,
      getSceneColorCopyTexture: () => this.sizedTextures.sceneColorCopy,
      getSceneDepthTexture: () => this.sizedTextures.sceneDepth,
    });
    const cutsceneEffectPass = new CutsceneEffectPass(this.context.getSceneColorFormat(), {
      getSceneColorTexture: () => this.sizedTextures.sceneColor,
      getSceneDepthTexture: () => this.sizedTextures.sceneDepth,
    });
    const bloomPass = new BloomPass({
      getInputTexture: () => this.sizedTextures.sceneColor,
      getDepthStencilTexture: () => this.sizedTextures.depth,
    });
    const tonemapPass = new TonemapPass('rgba8unorm', {
      getInputTexture: () => this.sizedTextures.sceneColor,
      getBloomView: () => bloomPass.getBloomView(),
      getOutputView: () => this.sizedTextures.ldr.createView(),
    });
    const taaPass = new TAAPass({
      getInputTexture: () => this.sizedTextures.ldr,
      getDepthTexture: () => this.sizedTextures.depth,
    });
    const fxaaPass = new FXAAPass();
    const debugViewPass = new DebugViewPass({
      getSceneColor: () => this.sizedTextures.sceneColor,
      getBloomLevelView: (level) => bloomPass.getLevelView(level),
      getDepthStencilTexture: () => this.sizedTextures.depth,
      getLdrTexture: () => this.sizedTextures.ldr,
      getOutputView: () => this.context.getContext().getCurrentTexture().createView(),
    });
    const blitPass = new BlitPass({
      getOutputView: () => this.context.getContext().getCurrentTexture().createView(),
    });

    return {
      // In dependency order: a stage reading another's output comes after it
      computePass: new ComputePass([
        new ClothStage(),
        new FactoryStage(),
        fieldStage,
        new InstanceCullStage(),
      ]),
      environmentBakePass,
      aerialPerspective,
      clouds,
      fieldMedia,
      sharpenPass: new SharpenPass(),
      upscalePass: new UpscalePass(),
      characterShadowPass,
      sceneShadowPass,
      depthPrepass,
      forwardPass,
      dofPass,
      cutsceneEffectPass,
      bloomPass,
      tonemapPass,
      debugViewPass,
      taaPass,
      fxaaPass,
      blitPass,
    };
  }

  /**
   * Create the canvas-sized render targets. Pure: it allocates and returns, so the caller
   * decides when they are installed — which is what lets the constructor assign them
   * directly (no definite-assignment assertion) while onResize just reassigns.
   */
  private createSizedTextures(): SizedTextures {
    const canvas = this.renderSize();
    const depth = this.device.createTexture({
      size: {
        width: canvas.width,
        height: canvas.height,
      },
      format: this.context.getDepthStencilFormat(),
      // TEXTURE_BINDING: the TAA pass reads the depth aspect for reprojection, the scene depth
      // resolve copies it, the bloom prefilter reads the stencil aspect for the character mask
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      label: 'Depth Texture',
    });
    console.log('[WebGPURenderer] Created depth texture');

    // create the scene depth texture (sampleable; same lifetime rules as the depth texture)
    const sceneDepth = this.device.createTexture({
      size: {
        width: canvas.width,
        height: canvas.height,
      },
      format: this.context.getPrepassDepthFormat(),
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      label: 'Scene Depth Texture',
    });
    console.log('[WebGPURenderer] Created scene depth texture');

    // create the encoded-LDR tonemap target consumed by FXAA (same lifetime rules)
    const ldr = this.device.createTexture({
      size: {
        width: canvas.width,
        height: canvas.height,
      },
      format: 'rgba8unorm',
      // COPY_SRC: the tonemap pass's diff debug view holds a copy of it
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC,
      label: 'LDR Texture',
    });
    console.log('[WebGPURenderer] Created LDR texture');

    // create HDR scene-color target (same lifetime rules as the depth texture)
    const sceneColor = this.device.createTexture({
      size: {
        width: canvas.width,
        height: canvas.height,
      },
      format: this.context.getSceneColorFormat(),
      // COPY_SRC: the distortion phase samples a copy of it (sceneColorCopy)
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC,
      label: 'Scene Color Texture',
    });
    console.log('[WebGPURenderer] Created HDR scene color texture');

    const sceneColorCopy = this.device.createTexture({
      size: {
        width: canvas.width,
        height: canvas.height,
      },
      format: this.context.getSceneColorFormat(),
      usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING,
      label: 'Scene Color Copy Texture',
    });

    return { depth, sceneDepth, ldr, sceneColor, sceneColorCopy };
  }

  /**
   * Ensure essential resources are created for PipelineManager
   * This is a minimal fix for the current resource preparation issue
   */
  private ensureEssentialResources(): void {
    // Create TimeBindGroup layout using shader manager
    const timeBindGroupLayout = this.bindGroupManager.createBindGroupLayout(
      persistent('timeBindGroupLayout'),
      {
        entries: [
          {
            binding: 0,
            visibility: BindGroupLayoutVisibility.VERTEX_FRAGMENT,
            buffer: { type: 'uniform' },
          },
        ],
        label: 'TimeBindGroup Layout',
      },
    );

    this.bindGroupManager.createBindGroup(persistent('timeBindGroup'), {
      layout: timeBindGroupLayout,
      entries: [
        {
          binding: 0,
          resource: { buffer: this.timeManager.getBuffer() },
        },
      ],
      label: 'timeBindGroup',
    });

    // MVP bind group layout is now handled by MVPUniformManager

    // Ensure material bind group layout exists for texture support
    this.bindGroupManager.createBindGroupLayout(persistent(MATERIAL_BIND_GROUP_LAYOUT_ID), {
      entries: MATERIAL_BIND_GROUP_LAYOUT_ENTRIES,
      label: 'MaterialBindGroup Layout',
    });
    console.log('[WebGPURenderer] Created material bind group layout for PipelineManager');

    // Ensure default GLTF textures exist and have pixel data uploaded before binding them
    this.createDefaultGLTFTextures();

    const whiteTexture = this.textureManager.getTexture('gltf_default_white')!;
    const sampler = this.textureManager.createSampler(persistent('clamp'), {
      id: 'default_white_sampler',
      addressMode: 'clamp-to-edge',
      magFilter: 'linear',
      minFilter: 'linear',
    });

    const textureBindGroupLayout = this.bindGroupManager.createBindGroupLayout(
      persistent('textureBindGroupLayout'),
      {
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        ],
        label: 'TextureBindGroup Layout',
      },
    );
    this.bindGroupManager.createBindGroup(persistent('textureBindGroup'), {
      layout: textureBindGroupLayout,
      entries: [
        { binding: 0, resource: whiteTexture.createView() },
        { binding: 1, resource: sampler },
      ],
      label: 'textureBindGroup',
    });
    console.log('[WebGPURenderer] Created texture bind group');

    const materialBuffer = this.bufferManager.createCustomBuffer(
      persistent('default_material_buffer'),
      {
        type: BufferType.UNIFORM,
        size: 32,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      },
    );
    const emptyShaderParams = createEmptyShaderParamsBuffer(this.bufferManager);

    // Get the existing material bind group layout (created earlier)
    const materialBindGroupLayout = this.bindGroupManager.getBindGroupLayout(
      MATERIAL_BIND_GROUP_LAYOUT_ID,
    );
    if (!materialBindGroupLayout) {
      throw new Error('Material bind group layout not found');
    }

    this.bindGroupManager.createBindGroup(persistent('materialBindGroup'), {
      layout: materialBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: materialBuffer } }, // material buffer
        { binding: SHADER_PARAMS_BINDING, resource: { buffer: emptyShaderParams } },
      ],
      label: 'materialBindGroup',
    });
    console.log('[WebGPURenderer] Created material bind group');

    // Create GLTF PBR material bind group layout
    this.bindGroupManager.createBindGroupLayout(persistent('gltfPbrMaterialBindGroupLayout'), {
      entries: [
        // Material uniforms
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        // Base color texture and sampler
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float' },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: 'filtering' },
        },
        // Metallic roughness texture and sampler
        {
          binding: 3,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float' },
        },
        {
          binding: 4,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: 'filtering' },
        },
        // Normal texture and sampler
        {
          binding: 5,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float' },
        },
        {
          binding: 6,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: 'filtering' },
        },
        // Occlusion texture and sampler
        {
          binding: 7,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float' },
        },
        {
          binding: 8,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: 'filtering' },
        },
        // Emissive texture and sampler
        {
          binding: 9,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float' },
        },
        {
          binding: 10,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: 'filtering' },
        },
      ],
      label: 'GLTF PBR Material Bind Group Layout',
    });
    console.log('[WebGPURenderer] Created GLTF PBR material bind group layout');
  }

  /**
   * Create default GLTF textures for PBR materials
   */
  private createDefaultGLTFTextures(): void {
    // Create default white texture for base color
    this.textureManager.createTexture(persistent('gltf_default_white'), {
      id: 'gltf_default_white',
      width: 1,
      height: 1,
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });

    // Create default black texture (a mask slot left empty: no coverage)
    this.textureManager.createTexture(persistent('gltf_default_black'), {
      id: 'gltf_default_black',
      width: 1,
      height: 1,
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });

    // Create default normal texture (neutral normal: 0.5, 0.5, 1.0)
    this.textureManager.createTexture(persistent('gltf_default_normal'), {
      id: 'gltf_default_normal',
      width: 1,
      height: 1,
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });

    // Unity's built-in "bump" (0.5, 0.5, 1, 0.5): the Properties default of an HGRP data slot
    // whose alpha is part of the formula (the fur direction map's strand length)
    this.textureManager.createTexture(persistent('gltf_default_bump'), {
      id: 'gltf_default_bump',
      width: 1,
      height: 1,
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });

    // Create default metallic roughness texture (white = no metallic, no roughness)
    this.textureManager.createTexture(persistent('gltf_default_metallic_roughness'), {
      id: 'gltf_default_metallic_roughness',
      width: 1,
      height: 1,
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });

    // Create default occlusion texture (white = no occlusion)
    this.textureManager.createTexture(persistent('gltf_default_occlusion'), {
      id: 'gltf_default_occlusion',
      width: 1,
      height: 1,
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });

    // Create default emissive texture (black = no emission)
    this.textureManager.createTexture(persistent('gltf_default_emissive'), {
      id: 'gltf_default_emissive',
      width: 1,
      height: 1,
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });

    // Create GLTF samplers
    // use default sampler

    // Upload default texture data
    this.uploadDefaultGLTFTextureData();

    console.log('[WebGPURenderer] Created default GLTF textures and samplers');
  }

  /**
   * Upload default texture data for GLTF textures
   */
  private uploadDefaultGLTFTextureData(): void {
    // Upload white texture data (1, 1, 1, 1)
    const whiteData = new Uint8Array([255, 255, 255, 255]);
    const whiteTexture = this.textureManager.getTexture('gltf_default_white');
    if (whiteTexture) {
      this.device.queue.writeTexture(
        { texture: whiteTexture },
        whiteData,
        { bytesPerRow: 4 },
        { width: 1, height: 1 },
      );
    }

    // Upload black texture data (0, 0, 0, 1)
    const blackTexture = this.textureManager.getTexture('gltf_default_black');
    if (blackTexture) {
      this.device.queue.writeTexture(
        { texture: blackTexture },
        new Uint8Array([0, 0, 0, 255]),
        { bytesPerRow: 4 },
        { width: 1, height: 1 },
      );
    }

    // Upload normal texture data (0.5, 0.5, 1.0, 1.0) -> (128, 128, 255, 255)
    const normalData = new Uint8Array([128, 128, 255, 255]);
    const normalTexture = this.textureManager.getTexture('gltf_default_normal');
    if (normalTexture) {
      this.device.queue.writeTexture(
        { texture: normalTexture },
        normalData,
        { bytesPerRow: 4 },
        { width: 1, height: 1 },
      );
    }

    const bumpTexture = this.textureManager.getTexture('gltf_default_bump');
    if (bumpTexture) {
      this.device.queue.writeTexture(
        { texture: bumpTexture },
        new Uint8Array([128, 128, 255, 128]),
        { bytesPerRow: 4 },
        { width: 1, height: 1 },
      );
    }

    // Upload metallic roughness texture data (0, 1, 0, 1) -> (0, 255, 0, 255)
    const metallicRoughnessData = new Uint8Array([0, 255, 0, 255]);
    const metallicRoughnessTexture = this.textureManager.getTexture(
      'gltf_default_metallic_roughness',
    );
    if (metallicRoughnessTexture) {
      this.device.queue.writeTexture(
        { texture: metallicRoughnessTexture },
        metallicRoughnessData,
        { bytesPerRow: 4 },
        { width: 1, height: 1 },
      );
    }

    // Upload occlusion texture data (1, 1, 1, 1) -> (255, 255, 255, 255)
    const occlusionData = new Uint8Array([255, 255, 255, 255]);
    const occlusionTexture = this.textureManager.getTexture('gltf_default_occlusion');
    if (occlusionTexture) {
      this.device.queue.writeTexture(
        { texture: occlusionTexture },
        occlusionData,
        { bytesPerRow: 4 },
        { width: 1, height: 1 },
      );
    }

    // Upload emissive texture data (0, 0, 0, 1) -> (0, 0, 0, 255)
    const emissiveData = new Uint8Array([0, 0, 0, 255]);
    const emissiveTexture = this.textureManager.getTexture('gltf_default_emissive');
    if (emissiveTexture) {
      this.device.queue.writeTexture(
        { texture: emissiveTexture },
        emissiveData,
        { bytesPerRow: 4 },
        { width: 1, height: 1 },
      );
    }
  }

  get frameInFlight(): boolean {
    return this.framePending;
  }

  /** Draws a frame; one at a time (IWebGPURenderer.render). */
  async render(deltaTime: number, frameData: FrameData): Promise<void> {
    if (this.framePending) {
      throw new Error('[WebGPURenderer] render() while a frame is in flight');
    }
    if (!frameData.scene.camera) {
      console.warn('No camera entity provided in render context');
      return;
    }

    this.framePending = true;
    this.encoding++;
    try {
      // Begin frame
      this.beginFrame(frameData.globalUniforms);

      // Render frame
      await this.renderTick(deltaTime, frameData);

      // End frame
      this.endFrame();

      notifyFramePresented();
    } catch (error) {
      console.error('Render loop error:', error);
    } finally {
      this.framePending = false;
      this.encodingDone();
    }
  }

  // The views the frame's cull sets are drawn from: the camera's, then the scene shadow's light
  private cullViews(frameData: FrameData): CullView[] {
    const { camera } = frameData.scene;
    const views: CullView[] = [
      {
        name: 'camera',
        viewProj: camera.viewProjectionMatrix,
        pixelScale: (camera.projectionMatrix[5] * this.renderSize().height) / 2,
      },
    ];
    const shadow = this.sceneShadowPass.cullView();
    if (shadow) views.push(shadow);
    return views;
  }

  async preload(sourceFrame: FrameData): Promise<void> {
    this.encoding++;
    try {
      const frameData = await this.entityVfxResolver.resolve(sourceFrame, false);
      await Promise.all([
        this.computePass.preload({ ...frameData, cullViews: [] }),
        this.characterShadowPass.preload(frameData),
        this.sceneShadowPass.preload(frameData),
        this.depthPrepass.preload(frameData),
        this.forwardPass.preload(frameData),
      ]);
    } finally {
      this.encodingDone();
    }
  }

  /**
   * Releases the GPU resources of a removed entity (resourceGraph.ts): its transform slots,
   * palettes, derived materials and particle batches, at the next point no frame is encoding.
   */
  releaseEntity(entityId: number): void {
    this.resourceManager.graph.release(entityRoot(entityId));
  }

  // Assets whose last user went evict first, so their GPU copies are released in the same pass
  private encodingDone(): void {
    if (--this.encoding > 0) return;
    assetRegistry.collect();
    for (const object of this.resourceManager.graph.collect()) {
      (object as { destroy?: () => void }).destroy?.();
    }
  }

  private async renderTick(deltaTime: number, sourceFrame: FrameData): Promise<void> {
    // Entity VFX become plain draws first, so every pass reads the same draw list
    const frameData = await this.entityVfxResolver.resolve(sourceFrame);
    const preparedScreenMaterials = await this.prepareScreenMaterials(frameData);
    // create command encoder
    const commandEncoder = this.device.createCommandEncoder();
    this.gpuPassTimer.beginFrame(commandEncoder);

    // pass sequence: depth prepass (sampleable scene depth for screen-space effects),
    // forward shading into the HDR scene-color target, bloom chain over it, tonemap
    // composite+resolve to encoded LDR, then the anti-aliasing stages the scene settings
    // select (TAA accumulating into its history, FXAA), the sharpen, and the blit that presents.
    // While a debug view is selected the debug view pass presents instead of the
    // anti-aliasing stages, and only the passes whose output it shows run.
    const debugView = activeDebugView();
    const aaMode = sceneSettings.antiAliasing;
    const useTaa = debugView === 'off' && (aaMode === 'taa' || aaMode === 'taa+fxaa');
    const useFxaa = aaMode === 'fxaa' || aaMode === 'taa+fxaa';

    // TAA jitter: sub-pixel offsets in NDC, applied to every draw's projection this frame
    const canvas = this.renderSize();
    const [jitterX, jitterY] = useTaa
      ? taaJitterPixels(frameData.globalUniforms.frameCount)
      : [0, 0];
    this.mvpUniformManager.setProjectionJitter(
      (2 * jitterX) / canvas.width,
      (2 * jitterY) / canvas.height,
    );

    // The shadow volume ahead of compute: the cull sets' casters are culled against its light.
    this.sceneShadowPass.prepare(frameData);
    // Compute first: its stages write buffers the passes below read, and must be the frame's
    // first writer of those the passes upload too (ComputeStage)
    this.computePass.prepare({ ...frameData, cullViews: this.cullViews(frameData) });
    // The light rig first: the SceneLighting uniform carries the rig's count and the shadow
    // map's light camera to the shading.
    const lightCount = packSceneLights(
      this.punctualLightData,
      frameData.scene.lights,
      this.materialFamilies,
    );
    const casters = await this.characterShadowPass.prepare(frameData, this.sceneShadowPass.active);
    const prepassDraws = await this.depthPrepass.prepare(frameData);
    if (lightCount > 0) {
      this.device.queue.writeBuffer(
        this.getPunctualLightBuffer(),
        0,
        this.punctualLightData,
        0,
        lightCount * SCENE_LIGHT_FLOATS,
      );
    }
    this.device.queue.writeBuffer(
      this.getSceneLightingBuffer(),
      0,
      packSceneLighting(
        this.sceneLightingData,
        lightCount,
        {
          lightViewProj: this.characterShadowPass.lightViewProj,
          params: this.characterShadowPass.shadowParams(),
          lookupOffsets: this.characterShadowPass.lookupOffsets(),
        },
        useTaa ? taaFrameIndex(frameData.globalUniforms.frameCount) : 0,
        this.sceneShadowPass.lookup(this.characterShadowPass.active),
        frameData.scene.screenEffects,
        frameData.scene.camera,
        this.environmentBakePass.getKeyLight(),
      ),
    );
    this.device.queue.writeBuffer(
      this.getDebugViewBuffer(),
      0,
      packMaterialDebugView(this.debugViewData),
    );
    this.computePass.encode(commandEncoder);
    this.environmentBakePass.execute(commandEncoder);
    this.aerialPerspective.compute(commandEncoder, frameData.scene.camera);
    const size = this.renderSize();
    this.clouds.compute(
      commandEncoder,
      frameData.scene.camera,
      size.width,
      size.height,
      sceneSettings.shaderClock ?? frameData.globalUniforms.time,
    );
    this.fieldMedia.prepare(
      commandEncoder,
      frameData.media,
      frameData.scene.camera,
      frameData.globalUniforms.time,
      size.width,
      size.height,
    );
    this.characterShadowPass.execute(commandEncoder, frameData, casters);
    this.sceneShadowPass.execute(commandEncoder, frameData);
    this.depthPrepass.execute(commandEncoder, frameData, prepassDraws);
    const runPostScreenEffects =
      debugView === 'off' || debugView === 'diff' || debugView === 'bloom';
    const deferLate = Boolean(runPostScreenEffects && frameData.scene.screenEffects.dof?.active);
    const encodeLate = await this.forwardPass.execute(commandEncoder, frameData, { deferLate });
    if (runPostScreenEffects) {
      this.dofPass.execute(
        commandEncoder,
        frameData.scene.screenEffects.dof,
        frameData.scene.camera,
      );
      encodeLate?.();
      this.encodeScreenMaterials(commandEncoder, preparedScreenMaterials, frameData);
      this.cutsceneEffectPass.execute(
        commandEncoder,
        frameData.scene.screenEffects.cutsceneEffect,
        frameData.scene.camera,
      );
    }
    if (debugView === 'off' || debugView === 'diff') {
      this.bloomPass.execute(
        commandEncoder,
        frameData.scene.screenEffects.characterBloom,
        frameData.scene.screenEffects.bloom,
      );
      this.tonemapPass.execute(
        commandEncoder,
        frameData.scene.screenEffects,
        frameData.scene.camera,
        sceneSettings.shaderClock ?? frameData.globalUniforms.time,
      );
    } else if (debugView === 'bloom') {
      this.bloomPass.execute(
        commandEncoder,
        frameData.scene.screenEffects.characterBloom,
        frameData.scene.screenEffects.bloom,
      );
    }

    if (debugView !== 'off') {
      this.taaPass.invalidateHistory();
      this.debugViewPass.execute(commandEncoder, debugView);
      this.submitFrame(commandEncoder);
      return;
    }

    let presented: GPUTexture = this.sizedTextures.ldr;
    if (useTaa) {
      this.taaPass.execute(commandEncoder, frameData.scene.camera);
      presented = this.taaPass.getOutputTexture();
    } else {
      this.taaPass.invalidateHistory();
    }
    if (useFxaa) {
      presented = this.fxaaPass.execute(commandEncoder, presented);
    }
    // Resampled to the canvas before the sharpen: sharpened first, the stretch would magnify the
    // edges' stair steps and the highlights' speckle the sharpen brought out
    const output = this.context.getContext().canvas;
    if (presented.width !== output.width || presented.height !== output.height) {
      presented = this.upscalePass.execute(commandEncoder, presented, output.width, output.height);
    }
    // The reference look sharpens the anti-aliased image before it is presented
    // (passes/SharpenPass.ts); after every AA stage, or the AA would soften what the sharpen
    // brought out
    if (sharpenSettings.enabled && sharpenSettings.amount > 0) {
      presented = this.sharpenPass.execute(commandEncoder, presented);
    }
    this.blitPass.execute(commandEncoder, presented);

    this.submitFrame(commandEncoder);
  }

  private async prepareScreenMaterials(frameData: FrameData): Promise<PreparedScreenMaterial[]> {
    const active = collectSortedScreenMaterials(frameData.scene.screenEffects);
    if (active.length === 0) return [];

    const rawRenderables = active.map((sm, index) =>
      buildScreenMaterialRenderable(sm, frameData.scene.camera, index),
    );
    const resolved = await this.entityVfxResolver.resolve({
      ...frameData,
      renderables: rawRenderables,
      particles: [],
    });
    const frameBindGroup = this.getShadingFrameBindGroup();
    const prepared: PreparedScreenMaterial[] = [];
    for (const renderable of resolved.renderables) {
      const family = this.materialFamilies.of(renderable.material.materialType);
      const semanticKey = generateSemanticPipelineKey(
        renderable.material,
        renderable.geometryData,
        {},
        family,
      );
      // Post-forward overlay pass: disable depth rejection/writes so foreground near-plane
      // geometry never clips fullscreen VFX, while group 3 still binds scene_depth.
      semanticKey.depthWrite = false;
      semanticKey.depthCompare = 'always';
      const pipeline = await this.pipelineManager.getPipeline(semanticKey);
      const geometry = this.geometryManager.createGeometryFromData(drawGeometryId(renderable), {
        geometryData: renderable.geometryData,
      });
      const bindings = await this.materialBinder.ensureMaterialBindings(renderable);
      if (renderable.material.materialType === 'gltf' || family) {
        bindings.group3 = frameBindGroup;
      }
      prepared.push({
        renderable,
        pipeline,
        geometry,
        group2: bindings.group2,
        group3: bindings.group3,
      });
    }
    return prepared;
  }

  private encodeScreenMaterials(
    commandEncoder: GPUCommandEncoder,
    prepared: readonly PreparedScreenMaterial[],
    frameData: FrameData,
  ): void {
    if (prepared.length === 0) return;

    const timeBindGroup = this.resourceManager.getBindGroupResource('timeBindGroup');
    if (!timeBindGroup) return;

    // Update _SceneColorTexture in case a screen material samples the resolved forward color
    commandEncoder.copyTextureToTexture(
      { texture: this.sizedTextures.sceneColor },
      { texture: this.sizedTextures.sceneColorCopy },
      [this.sizedTextures.sceneColor.width, this.sizedTextures.sceneColor.height],
    );

    const pass = commandEncoder.beginRenderPass({
      label: 'screen_material_overlay_pass',
      timestampWrites: this.gpuPassTimer.timestampWrites(commandEncoder, 'screenMaterial'),
      colorAttachments: [
        { view: this.sizedTextures.sceneColor.createView(), loadOp: 'load', storeOp: 'store' },
      ],
      depthStencilAttachment: {
        view: this.sizedTextures.depth.createView(),
        depthLoadOp: 'load',
        depthStoreOp: 'store',
        stencilLoadOp: 'load',
        stencilStoreOp: 'store',
      },
    });
    pass.setBindGroup(0, timeBindGroup.bindGroup);
    for (const item of prepared) {
      pass.setPipeline(item.pipeline);
      if (item.group2) pass.setBindGroup(2, item.group2);
      if (item.group3) pass.setBindGroup(3, item.group3);
      pass.setBindGroup(
        1,
        this.mvpUniformManager.updateMVPUniforms(item.renderable, item.geometry, frameData),
      );
      pass.setVertexBuffer(0, item.geometry.vertexBuffer);
      pass.setIndexBuffer(item.geometry.indexBuffer, item.geometry.indexFormat);
      pass.drawIndexed(item.geometry.indexCount);
    }
    pass.end();
  }

  private submitFrame(commandEncoder: GPUCommandEncoder): void {
    this.gpuPassTimer.endFrame(commandEncoder);
    this.device.queue.submit([commandEncoder.finish()]);
    this.gpuPassTimer.collect(commandEncoder);
  }

  /**
   * Group 3 for the material families' pipelines: per-frame globals (the scene depth view). Rebuilt only
   * when the scene depth texture is recreated (resize) — deliberately NOT cached by label in
   * BindGroupManager, which would go stale then.
   */
  private getShadingFrameBindGroup(): GPUBindGroup {
    const rain = this.getCharacterRainTexture();
    const snow = this.getCharacterSnowTexture();
    if (
      !this.shadingFrameBindGroup ||
      this.shadingFrameBindGroupTargets !== this.sizedTextures ||
      this.shadingFrameBindGroupWeather?.[0] !== rain ||
      this.shadingFrameBindGroupWeather[1] !== snow
    ) {
      this.shadingFrameBindGroup = this.device.createBindGroup({
        label: 'shadingFrameBindGroup',
        layout: getOrCreateShadingFrameBindGroupLayout(this.bindGroupManager),
        entries: [
          { binding: 0, resource: this.sizedTextures.sceneDepth.createView() },
          { binding: 1, resource: { buffer: this.getSceneLightingBuffer() } },
          { binding: 2, resource: { buffer: this.getDebugViewBuffer() } },
          { binding: 3, resource: { buffer: this.getPunctualLightBuffer() } },
          {
            binding: 4,
            resource: this.getKeyLightShadowMaps().createView({ dimension: '2d-array' }),
          },
          { binding: 5, resource: this.getCharacterShadowSampler() },
          { binding: 6, resource: this.environmentBakePass.getIBLView() },
          { binding: 7, resource: this.environmentBakePass.getSampler() },
          { binding: 8, resource: { buffer: this.environmentBakePass.getSHBuffer() } },
          { binding: 9, resource: this.sizedTextures.sceneColorCopy.createView() },
          { binding: 10, resource: this.getSceneColorSampler() },
          { binding: 11, resource: rain.createView({ dimension: '2d-array' }) },
          { binding: 12, resource: this.getCharacterRainSampler() },
          { binding: 13, resource: snow.createView({ dimension: '2d' }) },
        ],
      });
      this.shadingFrameBindGroupTargets = this.sizedTextures;
      this.shadingFrameBindGroupWeather = [rain, snow];
    }
    return this.shadingFrameBindGroup;
  }

  private getDebugViewBuffer(): GPUBuffer {
    if (!this.debugViewBuffer) {
      this.debugViewBuffer = this.device.createBuffer({
        label: 'materialDebugView',
        size: MATERIAL_DEBUG_VIEW_BYTE_SIZE,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
    }
    return this.debugViewBuffer;
  }

  private getKeyLightShadowMaps(): GPUTexture {
    this.keyLightShadowMaps ??= this.device.createTexture({
      label: 'keyLightShadowMaps',
      size: [KEY_LIGHT_SHADOW_MAP_SIZE, KEY_LIGHT_SHADOW_MAP_SIZE, 2],
      format: KEY_LIGHT_SHADOW_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    return this.keyLightShadowMaps;
  }

  private getKeyLightShadowLayer(layer: number): GPUTextureView {
    return this.getKeyLightShadowMaps().createView({
      dimension: '2d',
      baseArrayLayer: layer,
      arrayLayerCount: 1,
    });
  }

  // A plain non-filtering sampler: the lookup gathers raw depths (textureGather) because the
  // shadow filter needs the blockers' distances, not only the comparison results
  // (lighting/character_shadow.wgsl).
  private getCharacterShadowSampler(): GPUSampler {
    if (!this.characterShadowSampler) {
      this.characterShadowSampler = this.device.createSampler({
        label: 'characterShadowSampler',
        magFilter: 'nearest',
        minFilter: 'nearest',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
    }
    return this.characterShadowSampler;
  }

  // The array follows sceneWeather.rainTextures: built when a stage hands the images over,
  // neutral layers until then — a flat normal and no mask, so only the procedural drops show
  private getCharacterRainTexture(): GPUTexture {
    const source = sceneWeather.rainTextures;
    if (this.characterRainTexture && this.characterRainSource === source) {
      return this.characterRainTexture;
    }
    this.characterRainTexture?.destroy();
    if (source) {
      this.characterRainTexture = this.textureManager.createArrayTexture(
        'characterRainTextures',
        CHARACTER_RAIN_TEXTURE_LAYERS.map((layer) => source[layer]),
        'rgba8unorm',
      );
    } else {
      this.characterRainTexture = this.neutralWeatherTexture(
        'characterRainTextures_neutral',
        CHARACTER_RAIN_TEXTURE_LAYERS.length,
      );
    }
    this.characterRainSource = source;
    return this.characterRainTexture;
  }

  // Follows sceneWeather.snowTexture as the rain array follows its images; neutral until then,
  // where the snow still settles on the upward faces, untextured
  private getCharacterSnowTexture(): GPUTexture {
    const source = sceneWeather.snowTexture;
    if (this.characterSnowTexture && this.characterSnowSource === source) {
      return this.characterSnowTexture;
    }
    this.characterSnowTexture?.destroy();
    this.characterSnowTexture = source
      ? this.textureManager.createArrayTexture('characterSnowTexture', [source], 'rgba8unorm')
      : this.neutralWeatherTexture('characterSnowTexture_neutral', 1);
    this.characterSnowSource = source;
    return this.characterSnowTexture;
  }

  // A 1x1 weather map per layer: a flat normal (xy 0.5) and no mask or threshold (zw 0)
  private neutralWeatherTexture(label: string, layers: number): GPUTexture {
    const texture = this.device.createTexture({
      label,
      size: { width: 1, height: 1, depthOrArrayLayers: layers },
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.device.queue.writeTexture(
      { texture },
      new Uint8Array(Array.from({ length: layers }, () => [128, 128, 0, 0]).flat()),
      { bytesPerRow: 4, rowsPerImage: 1 },
      { width: 1, height: 1, depthOrArrayLayers: layers },
    );
    return texture;
  }

  // sampler_LinearRepeat (trilinear)
  private getCharacterRainSampler(): GPUSampler {
    if (!this.characterRainSampler) {
      this.characterRainSampler = this.device.createSampler({
        label: 'characterRainSampler',
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'linear',
        addressModeU: 'repeat',
        addressModeV: 'repeat',
      });
    }
    return this.characterRainSampler;
  }

  // _SceneColorTexture is sampled through sampler_LinearClamp
  private getSceneColorSampler(): GPUSampler {
    if (!this.sceneColorSampler) {
      this.sceneColorSampler = this.device.createSampler({
        label: 'sceneColorSampler',
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
    }
    return this.sceneColorSampler;
  }

  // Allocated at its capacity once: the bind group is cached across frames, so the buffer's
  // size cannot follow the rig's length.
  private getPunctualLightBuffer(): GPUBuffer {
    if (!this.punctualLightBuffer) {
      this.punctualLightBuffer = this.device.createBuffer({
        label: 'punctualLights',
        size: SCENE_LIGHT_CAPACITY * SCENE_LIGHT_BYTE_SIZE,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
    }
    return this.punctualLightBuffer;
  }

  private getSceneLightingBuffer(): GPUBuffer {
    if (!this.sceneLightingBuffer) {
      this.sceneLightingBuffer = this.device.createBuffer({
        label: 'sceneLighting',
        size: SCENE_LIGHTING_BYTE_SIZE,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
    }
    return this.sceneLightingBuffer;
  }

  getDevice(): GPUDevice {
    return this.device;
  }

  updateContextConfig(config: ContextConfig): void {
    this.context.getContext().configure({
      device: this.device,
      format: navigator.gpu.getPreferredCanvasFormat(),
      // Keep the sRGB view usable after reconfiguration (the tonemap pass targets it)
      viewFormats: [this.context.getSwapchainSrgbViewFormat()],
      alphaMode: 'opaque',
    });
  }

  setBackgroundImage(image: HTMLImageElement): void {
    return;
  }

  /**
   * The canvas has a new pixel size (WebGPURenderSystem owns that). Every canvas-sized target is
   * recreated as a set; the passes hold them through closures and key their own resources —
   * bind groups, the TAA history, the bloom chain — on the input texture's identity, so they
   * rebuild themselves on the next frame. Pipelines are NOT invalidated: a render pipeline is
   * built from formats and shaders, none of which the canvas size touches, and dropping the
   * cache here would recompile every HGRP permutation on every frame of a window drag.
   */
  onResize(): void {
    this.sizedTextures = this.createSizedTextures();
  }

  setRenderScale(scale: number): void {
    if (scale === this.renderScale) return;
    this.renderScale = scale;
    this.sizedTextures = this.createSizedTextures();
  }

  // The size every scene and post target is drawn at
  private renderSize(): { width: number; height: number } {
    const canvas = this.context.getContext().canvas;
    return {
      width: Math.max(Math.round(canvas.width * this.renderScale), 1),
      height: Math.max(Math.round(canvas.height * this.renderScale), 1),
    };
  }
}

interface PreparedScreenMaterial {
  renderable: RenderData;
  pipeline: GPURenderPipeline;
  geometry: ReturnType<GeometryManager['createGeometryFromData']>;
  group2?: GPUBindGroup;
  group3?: GPUBindGroup;
}

const screenMaterialGeometries = new Map<string, GeometryData>();

function getScreenMaterialGeometry(
  meshMode: 'triangle' | 'grid6x6',
  gridMask?: number[],
): { geometryId: string; geometry: GeometryData } {
  const cols = meshMode === 'grid6x6' ? 6 : 1;
  const rows = meshMode === 'grid6x6' ? 6 : 1;
  const hasMask = meshMode === 'grid6x6' && gridMask?.length === cols * rows;
  const maskKey = hasMask ? gridMask.map((v) => (v ? '1' : '0')).join('') : 'full';
  const geometryId = `vfxpp_screen_${meshMode}_${maskKey}`;
  const cached = screenMaterialGeometries.get(geometryId);
  if (cached) return { geometryId, geometry: cached };

  const geometry = createGltfScreenGrid(cols, rows, hasMask ? gridMask : undefined);
  screenMaterialGeometries.set(geometryId, geometry);
  return { geometryId, geometry };
}

function buildScreenMaterialRenderable(
  sm: SceneScreenMaterial,
  camera: CameraData,
  layerIndex: number,
): RenderData {
  const { geometryId, geometry } = getScreenMaterialGeometry(sm.meshMode, sm.gridMask);
  const P = camera.projectionMatrix;
  const isOrtho = Math.abs(P[15] - 1) < 1e-4;
  const dist = isOrtho ? Math.max(camera.near + 0.01, 0.01) : Math.max(camera.near * 1.02, 0.01);
  const halfW = isOrtho
    ? 1 / Math.max(Math.abs(P[0]), 1e-6)
    : dist / Math.max(Math.abs(P[0]), 1e-6);
  const halfH = isOrtho
    ? 1 / Math.max(Math.abs(P[5]), 1e-6)
    : dist / Math.max(Math.abs(P[5]), 1e-6);
  const local = mat4.fromValues(halfW, 0, 0, 0, 0, halfH, 0, 0, 0, 0, 1, 0, 0, 0, -dist, 1);
  const worldMatrix = mat4.multiply(mat4.create(), camera.inverseViewMatrix, local);
  const normalMatrix = mat4.clone(camera.inverseViewMatrix);
  normalMatrix[12] = 0;
  normalMatrix[13] = 0;
  normalMatrix[14] = 0;
  const key = `vfxpp_screen_material_${sm.entityId}_${layerIndex}`;
  return {
    entityId: sm.entityId,
    type: 'gltf',
    geometryId,
    geometryData: geometry,
    uniformKey: key,
    worldMatrix,
    normalMatrix,
    material: sm.material,
    materialKey: sm.materialKey,
    renderOrder: 10000 + layerIndex,
    castShadow: false,
    vfx: sm.override ? { key, override: sm.override, overlays: [] } : undefined,
  };
}
