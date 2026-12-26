import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { Mesh3DComponent } from '../../components/physics/mesh/Mesh3DComponent';
import { PMXMeshComponent } from '../../components/physics/mesh/PMXMeshComponent';
import { PMXBoneComponent } from '../../components/rendering/PMXBoneComponent';
import { PMXMorphComponent } from '../../components/rendering/PMXMorphComponent';
import { ClothComponent } from '../../components/rendering/ClothComponent';
import { AfterImageGhostComponent } from '../../components/rendering/AfterImageGhostComponent';
import { AnimatedMaterialComponent } from '../../components/rendering/AnimatedMaterialComponent';
import { EffectMeshComponent } from '../../components/rendering/EffectMeshComponent';
import { WeatherExposureComponent } from '../../components/environment/WeatherExposureComponent';
import type { EntityRenderVfxAsset } from '@renderer/assets/vfx/resources';
import { EntityRenderVfxComponent } from '../../components/rendering/EntityRenderVfxComponent';
import { ParticleEffectComponent } from '../../components/rendering/ParticleEffectComponent';
import { FactoryComponent } from '../../components/factory/FactoryComponent';
import { FieldSimulationComponent } from '../../components/rendering/FieldSimulationComponent';
import { InstanceRenderComponent } from '../../components/rendering/InstanceRenderComponent';
import type { FactoryJob } from '@renderer/frame/factory';
import type { FieldJob, FieldMedium } from '@renderer/frame/fields';
import { ParticleRenderComponent } from '../../components/rendering/ParticleRenderComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import { ActiveCameraTag } from '../../components/rendering/camera/ActiveCameraTag';
import { BackdropTag } from '../../components/rendering/BackdropTag';
import {
  type CaptureBackground,
  type CaptureQuality,
  type CapturedFrame,
  isMatteBackground,
} from '@renderer/frame/capture';
import { Camera3DComponent } from '../../components/rendering/camera/Camera3DComponent';
import { MaterialComponent } from '../../components/rendering/render/MaterialComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { Entity } from '@ecs/core/ecs/Entity';
import { System } from '@ecs/core/ecs/System';
import { RectArea, Vec3 } from '@ecs/types/types';
import { markSceneSurface } from '@ecs/utils/sceneSurface';
import { GLTFModel } from '@renderer/assets/GltfModel';
import { PMXModel } from '@renderer/assets/PMXModel';
import {
  CameraData,
  ClothJob,
  FrameData,
  InstanceBatch,
  LightData,
  ParticleBatch,
  RenderData,
  RenderEntityVfx,
  RenderMaterialOverride,
  noScreenEffects,
  SceneColorAdjustment,
  SceneScreenEffects,
} from '@renderer/frame/types';
import { GeometryData, GeometryFactory } from '@renderer/geometry/GeometryFactory';
import { pmxMaterialRouting } from '@renderer/material/types';
import type { GPUFailure } from '@renderer/webGPU/core/GPUFailure';
import type { RendererExtensions } from '@renderer/webGPU/core/materialFamily';
import { createWebGPURenderer } from '@renderer/webGPU/create';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import { IWebGPURenderer } from '@renderer/webGPU/renderer/types/IWebGPURenderer';
import { GlobalUniforms, RenderStats, ViewportData } from '@renderer/webGPU/types';
import { mat3, mat4, type vec3 } from 'gl-matrix';
import { gltfInstanceWorldMatrix } from '../animation/skeletonModel';
import { entityVfxPreload, instanceEntityVfx } from './EntityRenderVfxSystem';
import { emptyWrites, mergeWrites } from './entityVfx/writes';
import { firstPersonCamera, headAround } from './firstPerson';
import { extractLights } from './lightExtraction';
import { isDrawn, passesCulling, ultimateShowCasters } from './visibility';
import { orthographicProjection, perspectiveProjection } from '@renderer/frame/sceneDepth';

/** What WebGPURenderSystem.preload builds the GPU resources of. */
export interface RenderPreload {
  entities: Entity[];
  // glTF model assets no entity carries yet (an effect's mesh renderers)
  models?: string[];
  // The render VFX such models will wear once entities show them
  worn?: { assetId: string; vfx: readonly EntityRenderVfxAsset[] }[];
  // Particle batches that have not emitted yet
  particles?: ParticleBatch[];
}

// Every renderable drawing a glTF asset's primitive shares its GPU geometry under this id
function gltfGeometryId(assetId: string, meshIndex: number, primitiveIndex: number): string {
  return `gltf_${assetId}_m${meshIndex}_p${primitiveIndex}`;
}

/**
 * Responsibilities:
 * - Canvas DOM management and lifecycle
 * - High-level rendering flow control
 * - Camera and viewport management
 * - Integration with ECS system
 * - Renderer instance management
 */
// What a PMX draw hands as its geometry data: none, the renderer builds it from the model
// (createPMXGeometry). One object for every draw, as a geometryId's data is replaced only when
// its object is (GeometryManager.drawGeometry)
const PMX_GEOMETRY: GeometryData = {
  vertices: new Float32Array(0),
  indices: new Uint16Array(0),
  vertexCount: 0,
  indexCount: 0,
  primitiveType: 'triangle-list',
  vertexFormat: 'pmx',
  bounds: { min: [0, 0, 0], max: [0, 0, 0] },
};

/** A capture as the frame sees it: its background, and whether the backdrop stays in it. */
export interface RenderCapture {
  background: CaptureBackground;
  /** Keep the BackdropTag entities (the floor, a set) under a transparent or keyed background */
  keepBackdrop: boolean;
  /** How much of the picture to draw (frame/capture.ts); omitted means the full chain */
  quality?: CaptureQuality;
}

export class WebGPURenderSystem extends System {
  static getInstance(): WebGPURenderSystem {
    if (!WebGPURenderSystem.instance) {
      throw new Error('WebGPURenderSystem instance not initialized');
    }
    return WebGPURenderSystem.instance as WebGPURenderSystem;
  }

  private static instance: WebGPURenderSystem;

  private canvas: HTMLCanvasElement;

  private renderer!: IWebGPURenderer; // This will actually be an IWebGPURenderer

  private rootElement: HTMLElement;
  private viewport: RectArea;
  private cameraTargetId?: string;
  private casters?: ReadonlySet<string>;
  // Where a first-person camera stands this frame: the head around it is not drawn to it
  private eyeCamera?: vec3;
  private cameraFollow: boolean = false;
  private readonly unshaken = mat4.create();

  private dpr: number = 1;
  // s of the ticks skipped while a frame was in flight
  private skippedTime = 0;
  /** Milliseconds the last frame took from render() to its submit. */
  submitMs = 0;
  // Render pixels per CSS pixel; undefined follows the device's own ratio
  private pixelRatio: number | undefined;
  // A capture's background drops the backdrop entities from the frame unless it keeps them
  private capture: RenderCapture | null = null;
  // The frame in flight, or the last one
  private frame: Promise<void> = Promise.resolve();
  private resizeObserver?: ResizeObserver;

  // New 3D camera system
  private activeCameraEntity?: Entity;
  private renderMode: 'AUTO' | '2D' | '3D' | 'MIXED' = '3D';

  // WebGPU specific
  private globalUniforms!: GlobalUniforms;
  private renderStats!: RenderStats;

  constructor(
    rootElement: HTMLElement,
    private readonly rendererExtensions: RendererExtensions = {},
    private readonly onDeviceLost?: (failure: GPUFailure) => void,
    bgImage?: HTMLImageElement,
  ) {
    super('WebGPURenderSystem', SystemPriorities.RENDER, 'render', { clock: 'presentation' });

    this.rootElement = rootElement;
    const dpr = this.getDPR();
    this.dpr = dpr;
    this.viewport = [0, 0, rootElement.clientWidth * dpr, rootElement.clientHeight * dpr];

    this.canvas = this.createCanvas();
    markSceneSurface(this.canvas);
    this.rootElement.appendChild(this.canvas);
    this.observeSize();

    // Initialize global uniforms and render stats
    this.globalUniforms = {
      time: 0,
      deltaTime: 0,
      frameCount: 0,
      screenSize: [0, 0],
      pixelRatio: dpr,
    };
    this.renderStats = {
      frameTime: 0,
      drawCalls: 0,
      triangles: 0,
      vertices: 0,
      bufferMemory: 0,
      textureMemory: 0,
    };

    WebGPURenderSystem.instance = this;

    if (bgImage) {
      // this.setBackgroundImage(bgImage);
      // WebGPU renderer will handle background differently
    }
  }

  async init(): Promise<void> {
    super.init();
    // Building the renderer needs an adapter and a device, so it can only happen here, in the
    // system's async init — the renderer has no half-built state to hand out earlier.
    const renderer = await createWebGPURenderer(
      this.rootElement,
      'webgpu-renderer',
      this.canvas,
      this.rendererExtensions,
      this.onDeviceLost,
    );
    this.setRenderer(renderer);
    this.world.onEntityRemoved.subscribe(this.releaseEntity);

    // @ts-expect-error - Adding renderer to window for debugging
    window.renderer = renderer;
  }

  // A removed entity's GPU resources (its transform slots, palettes, derived materials,
  // particle batches) go with it
  private readonly entityWorld = mat4.create();
  private readonly scratchMat3 = mat3.create();
  private readonly scratchNormal3 = mat3.create();

  private readonly releaseEntity = (entity: Entity): void => {
    this.renderer.releaseEntity(entity.numericId);
  };

  onDestroy(): void {
    this.world.onEntityRemoved.unsubscribe(this.releaseEntity);
    this.resizeObserver?.disconnect();
    window.removeEventListener('resize', this.onWindowResize);
    this.renderer.destroy();
  }

  private createCanvas(): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    this.applyCanvasSize(canvas);
    return canvas;
  }

  /**
   * Sizes the canvas to the root element at the current device pixel ratio, and reports whether
   * that changed anything. The backing store is what matters: WebGPU's swapchain follows
   * canvas.width/height with no reconfigure, and the projection's aspect ratio is read off the
   * same pair, so the picture cannot disagree with the surface it is drawn on.
   */
  private applyCanvasSize(canvas: HTMLCanvasElement): boolean {
    const dpr = window.devicePixelRatio || 1;
    const cssWidth = Math.max(this.rootElement.clientWidth, 1);
    const cssHeight = Math.max(this.rootElement.clientHeight, 1);
    const width = Math.max(Math.round(cssWidth * dpr), 1);
    const height = Math.max(Math.round(cssHeight * dpr), 1);
    if (canvas.width === width && canvas.height === height && this.dpr === dpr) {
      return false;
    }

    this.dpr = dpr;
    canvas.width = width;
    canvas.height = height;
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;
    return true;
  }

  private getDPR(): number {
    return window.devicePixelRatio || 1;
  }

  // Render pixels per canvas pixel: the canvas is always at the device's ratio, so a lower
  // density is resampled by the renderer's own filter, never stretched by the browser
  private renderScale(): number {
    return (this.pixelRatio ?? this.dpr) / this.dpr;
  }

  /** Pixels the scene is rendered at. */
  getRenderSize(): [number, number] {
    const scale = this.renderScale();
    return [Math.round(this.canvas.width * scale), Math.round(this.canvas.height * scale)];
  }

  setActiveCamera(entity: Entity): void {
    this.activeCameraEntity = entity;
  }

  getActiveCamera(): Entity | undefined {
    return this.activeCameraEntity;
  }

  getGlobalUniforms(): GlobalUniforms {
    return this.globalUniforms;
  }

  // Time-driven shading runs on the world's simulation clock, so it stops with the world
  private updateGlobalUniforms(deltaTime?: number): void {
    const frameDelta = deltaTime ?? this.globalUniforms.deltaTime;
    this.globalUniforms.deltaTime = this.world.simulationStep(frameDelta);
    this.globalUniforms.time = this.world.simulationTime;
    this.globalUniforms.frameCount++;
    this.globalUniforms.pixelRatio = this.dpr;
  }

  getRenderStats(): RenderStats {
    return this.renderStats;
  }

  setRenderer(renderer: IWebGPURenderer): void {
    this.renderer = renderer;
    renderer.setRenderScale(this.renderScale());
  }

  getRenderer(): IWebGPURenderer {
    return this.renderer;
  }

  /**
   * Resizes the canvas to the root element and hands the renderer its new target size. The
   * canvas is the authority: the projection's aspect ratio is read off its backing store
   * (updateCameraMatrices), so the picture cannot disagree with the surface it is drawn on.
   * Idempotent — the observer calls it for every layout change, including ones that do not
   * change the pixel size.
   */
  /**
   * The root element (or the device pixel ratio) changed. Idempotent: the observer fires for
   * every layout change, most of which do not change the pixel size.
   */
  onResize(): void {
    if (!this.applyCanvasSize(this.canvas)) {
      return;
    }
    this.setViewport([0, 0, this.canvas.width, this.canvas.height]);
    this.globalUniforms.screenSize = [this.canvas.width / this.dpr, this.canvas.height / this.dpr];
    // Absent until the async init has built it; the canvas it will read is already correct.
    this.renderer?.setRenderScale(this.renderScale());
    this.renderer?.onResize();
  }

  private observeSize(): void {
    // The element's own size changes (a resized window, a changed layout) and, separately, the
    // device pixel ratio does — moving the window to another display fires no ResizeObserver.
    this.resizeObserver = new ResizeObserver(() => this.onResize());
    this.resizeObserver.observe(this.rootElement);
    window.addEventListener('resize', this.onWindowResize);
  }

  private readonly onWindowResize = (): void => this.onResize();

  /**
   * The rendered pixels per CSS pixel, undefined for the device's own. Fragment work scales with
   * its square, so a high-density phone screen at its native ratio draws more pixels than a
   * desktop 1080p one. The canvas stays at the device's ratio; the renderer resamples to it.
   */
  setPixelRatio(ratio: number | undefined): void {
    this.pixelRatio = ratio;
    this.renderer?.setRenderScale(this.renderScale());
  }

  getPixelRatio(): number {
    return this.pixelRatio ?? this.dpr;
  }

  getViewport(): RectArea {
    return this.viewport;
  }

  setBackgroundImage(image: HTMLImageElement): void {
    // WebGPU renderer will handle background differently
    // this.renderer.setBackgroundImage(image);
  }

  setViewport(viewport: RectArea): void {
    this.viewport[0] = viewport[0];
    this.viewport[1] = viewport[1];
    this.viewport[2] = viewport[2];
    this.viewport[3] = viewport[3];
  }

  setCameraTarget(entityId: string): void {
    this.cameraTargetId = entityId;
  }

  setCameraFollow(entityId: string): void {
    this.cameraTargetId = entityId;
    this.cameraFollow = true;
  }

  private filterEntities(): Entity[] {
    const hasMesh = (entity: Entity) =>
      entity.hasComponent(Mesh3DComponent.componentName) ||
      entity.hasComponent(PMXMeshComponent.componentName);
    return this.world.getEntitiesByCondition(
      (entity) =>
        entity.hasComponent(MeshRenderComponent.componentName) &&
        entity.hasComponent(Transform3DComponent.componentName) &&
        hasMesh(entity),
    );
  }

  update(deltaTime: number): void {
    // One frame at a time (IWebGPURenderer.render): a tick that finds the last frame still in
    // flight draws nothing, and the next frame takes the time it skipped
    if (this.renderer.frameInFlight) {
      this.skippedTime += deltaTime;
      return;
    }
    deltaTime += this.skippedTime;
    this.skippedTime = 0;
    this.updateGlobalUniforms(deltaTime);

    this.casters = ultimateShowCasters(this.world);
    this.eyeCamera = firstPersonCamera(this.world);
    const frameData = this.frameDataOf(
      this.generateRenderData(),
      this.gatherParticles(),
      this.gatherLights(),
      this.sceneColorAdjustment(),
      this.screenEffects(),
      this.gatherCloth(),
      this.gatherInstances(),
      this.gatherFactories(),
      ...this.gatherFields(),
    );

    // Resolved at submit; render() reports its own errors
    const start = performance.now();
    this.frame = this.renderer
      .render(deltaTime, frameData)
      .then(() => void (this.submitMs = performance.now() - start));
  }

  /** Resolves once no frame is in flight: the next update draws one rather than skipping. */
  idle(): Promise<void> {
    return this.frame;
  }

  /**
   * Builds every GPU resource the requested draws need (WebGPURenderer.preload) while they are
   * off screen, so the frame that first shows them does not stall compiling their pipelines.
   * Draws hidden entities and every mesh instance of them, whatever its visibility now.
   */
  preload(request: RenderPreload): Promise<void> {
    const renderables = [
      ...request.entities.flatMap((entity) => this.extractEntityRenderData(entity, true)),
      ...(request.models ?? []).flatMap((assetId) => this.modelRenderData(assetId)),
      ...(request.worn ?? []).flatMap(({ assetId, vfx }) => this.modelRenderData(assetId, vfx)),
    ];
    const cloth = request.entities.flatMap(
      (entity) => entity.tryGetComponent(ClothComponent)?.job ?? [],
    );
    const instances = request.entities.flatMap(
      (entity) => entity.tryGetComponent(InstanceRenderComponent)?.batches ?? [],
    );
    return this.renderer.preload(
      this.frameDataOf(
        renderables,
        request.particles ?? [],
        [],
        undefined,
        undefined,
        cloth,
        instances,
      ),
    );
  }

  private frameDataOf(
    renderables: RenderData[],
    particles: ParticleBatch[],
    lights: LightData[],
    colorAdjustment: SceneColorAdjustment = { scale: [1, 1, 1], saturation: 1 },
    screenEffects: SceneScreenEffects = noScreenEffects(),
    cloth: ClothJob[] = [],
    instances: InstanceBatch[] = [],
    factories: FactoryJob[] = [],
    fields: FieldJob[] = [],
    media: FieldMedium[] = [],
  ): FrameData {
    const viewportData: ViewportData = {
      x: this.viewport[0],
      y: this.viewport[1],
      width: this.viewport[2],
      height: this.viewport[3],
    };
    const camera = this.prepareCameraData(); // Pass the camera entity
    return {
      scene: {
        camera,
        lights,
        environment: {
          ambientColor: [0, 0, 0],
          ambientIntensity: 0,
        },
        colorAdjustment,
        screenEffects,
        cover: this.activeCameraEntity?.tryGetComponent(Camera3DComponent)?.cover,
      },
      renderables, // all renderable entities
      particles,
      instances,
      cloth,
      factories,
      fields,
      media,
      config: {
        viewport: viewportData,
        renderMode: this.renderMode,
        enableFrustumCulling: true,
        enableOcclusion: false,
        maxDrawCalls: 1000,
      },
      globalUniforms: this.globalUniforms,
    };
  }

  /** A glTF model no entity carries yet, at the origin: what a preload needs of its draws. */
  private modelRenderData(
    assetId: string,
    worn: readonly EntityRenderVfxAsset[] = [],
  ): RenderData[] {
    const model = assetRegistry.getAssetDescriptor<'gltf'>(assetId)?.rawData as
      | GLTFModel
      | undefined;
    if (!model) return [];
    const identity = mat4.create() as Float32Array;
    const vfx = new EntityRenderVfxComponent();
    for (const asset of worn) vfx.register(asset);
    const { contributions } = entityVfxPreload(vfx);
    return model.instances.flatMap((instance, instanceIndex) => {
      const instanceVfx = instanceEntityVfx(vfx, instanceIndex, contributions);
      return model.meshes[instance.meshIndex].primitives.map((primitive, primitiveIndex) => ({
        entityId: -1,
        type: 'gltf',
        assetId,
        geometryId: gltfGeometryId(assetId, instance.meshIndex, primitiveIndex),
        geometryData: primitive.geometry,
        uniformKey: `preload_${assetId}_i${instanceIndex}`,
        worldMatrix: identity,
        normalMatrix: identity,
        material: primitive.material,
        materialKey: primitive.material.materialKey,
        renderOrder: 0,
        castShadow: true,
        vfx: instanceVfx && {
          ...instanceVfx,
          key: `preload_vfx_${assetId}_i${instanceIndex}_p${primitiveIndex}`,
        },
      }));
    });
  }

  private gatherParticles(): ParticleBatch[] {
    const batches: ParticleBatch[] = [];
    for (const entity of this.world.getEntitiesWithComponents([ParticleRenderComponent])) {
      const particles = entity.getComponent<ParticleRenderComponent>(
        ParticleRenderComponent.componentName,
      );
      if (!particles || !this.shown(entity)) continue;
      for (const batch of particles.batches) if (batch.count > 0) batches.push(batch);
    }
    return batches;
  }

  private gatherInstances(): InstanceBatch[] {
    const batches: InstanceBatch[] = [];
    for (const entity of this.world.getEntitiesWithComponents([InstanceRenderComponent])) {
      if (!this.shown(entity)) continue;
      for (const batch of entity.tryGetComponent(InstanceRenderComponent)?.batches ?? []) {
        const { records } = batch;
        const empty =
          (records.kind === 'upload' || records.kind === 'static') && records.count === 0;
        if (!empty) batches.push(batch);
      }
    }
    return batches;
  }

  // Every factory's simulation runs, whether or not it is on screen
  private gatherFactories(): FactoryJob[] {
    const jobs: FactoryJob[] = [];
    for (const entity of this.world.getEntitiesWithComponents([FactoryComponent])) {
      const job = entity.tryGetComponent(FactoryComponent)?.job;
      if (job) jobs.push(job);
    }
    return jobs;
  }

  // Every field simulation runs, whether or not its entity is on screen, and what of it is
  // drawn as a medium
  private gatherFields(): [FieldJob[], FieldMedium[]] {
    const jobs: FieldJob[] = [];
    const media: FieldMedium[] = [];
    for (const entity of this.world.getEntitiesWithComponents([FieldSimulationComponent])) {
      const simulation = entity.tryGetComponent(FieldSimulationComponent);
      const job = simulation?.frame(entity.numericId);
      if (job) jobs.push(job);
      const medium = simulation?.medium(entity.numericId);
      if (medium) media.push(medium);
    }
    return [jobs, media];
  }

  // The light entities' lights and the effects' own. An effect's light lights what it reaches
  // whether or not the effect itself is in view
  private gatherLights(): LightData[] {
    const lights = extractLights(this.world);
    for (const entity of this.world.getEntitiesWithComponents([ParticleEffectComponent])) {
      const effect = entity.getComponent<ParticleEffectComponent>(
        ParticleEffectComponent.componentName,
      );
      if (!effect.effect.lights || !effect.simulation || !isDrawn(this.world, entity)) continue;
      effect.simulation.lights(lights);
    }
    return lights;
  }

  // The scene colour adjustment of the effects on screen (HGVFXManager: the minimum over them)
  private sceneColorAdjustment(): SceneColorAdjustment {
    const adjustment: SceneColorAdjustment = { scale: [1, 1, 1], saturation: 1 };
    for (const entity of this.world.getEntitiesWithComponents([ParticleEffectComponent])) {
      const effect = entity.getComponent<ParticleEffectComponent>(
        ParticleEffectComponent.componentName,
      );
      if (!effect.effect.sceneDarks || !effect.simulation || !this.shown(entity)) continue;
      effect.simulation.sceneColorAdjustment(adjustment);
    }
    return adjustment;
  }

  // The screen effects of the effects drawn, wherever they are (HGVFXManager: the most intense
  // of a kind)
  private screenEffects(): SceneScreenEffects {
    const effects = noScreenEffects();
    for (const entity of this.world.getEntitiesWithComponents([ParticleEffectComponent])) {
      const effect = entity.getComponent<ParticleEffectComponent>(
        ParticleEffectComponent.componentName,
      );
      if (!effect.effect.screenEffects || !effect.simulation || !isDrawn(this.world, entity)) {
        continue;
      }
      effect.simulation.screenEffects(effects);
    }
    return effects;
  }

  // Drawn this frame: its own and its visibility parents' switches, and the camera's culling
  // The bone cloth of the characters drawn this frame (ClothSystem filled their jobs)
  private gatherCloth(): ClothJob[] {
    const jobs: ClothJob[] = [];
    for (const entity of this.world.getEntitiesWithComponents([ClothComponent])) {
      const cloth = entity.getComponent<ClothComponent>(ClothComponent.componentName);
      if (cloth.enabled && cloth.hasPrevious && cloth.job && this.shown(entity)) {
        jobs.push(cloth.job);
      }
    }
    return jobs;
  }

  private shown(entity: Entity): boolean {
    return (
      isDrawn(this.world, entity) &&
      passesCulling(this.world, entity, this.casters) &&
      !(this.dropsBackdrop() && entity.hasComponent(BackdropTag.componentName))
    );
  }

  private dropsBackdrop(): boolean {
    const capture = this.capture;
    return capture !== null && isMatteBackground(capture.background) && !capture.keepBackdrop;
  }

  /**
   * What the frames are drawn against from the next one on, and so what a capture takes
   * (frame/capture.ts); `null` is the scene as it is. The viewport shows the capture's picture.
   */
  setCapture(capture: RenderCapture | null): void {
    this.capture = capture;
    this.renderer.setCaptureBackground(capture?.background ?? null, capture?.quality);
  }

  getCapture(): RenderCapture | null {
    return this.capture;
  }

  /** The next frame's picture, as setCapture asked for it. */
  captureFrame(): Promise<CapturedFrame> {
    return this.renderer.captureFrame();
  }

  /**
   * Generate render data from entities
   */
  private generateRenderData(): RenderData[] {
    const entities = this.filterEntities();
    const renderDataList: RenderData[] = [];

    for (const entity of entities) {
      const renderDataArray = this.extractEntityRenderData(entity);
      if (renderDataArray && renderDataArray.length > 0) {
        renderDataList.push(...renderDataArray);
      }
    }

    // Sort by render order for proper rendering sequence
    return renderDataList.sort((a, b) => a.renderOrder - b.renderOrder);
  }

  /**
   * Extract render data from a single entity
   */
  private extractEntityRenderData(entity: Entity, preload = false): RenderData[] {
    const transformComponent = entity.tryGetComponent(Transform3DComponent);
    const renderComponent = entity.tryGetComponent(MeshRenderComponent);

    // MeshRenderComponent.visible gates the whole entity here rather than at any
    // per-primitive site: it is the only point every mesh kind passes through, so a hidden
    // entity contributes no RenderData and therefore creates no GPU resources at all.
    // isDrawn adds its visibility parent's switch, up the chain, and an ultimate show culls
    // what is not its caster's (passesCulling).
    if (!transformComponent || !renderComponent || !(preload || this.shown(entity))) {
      return [];
    }

    // Check for PMX mesh component first
    const pmxMeshComponent = entity.tryGetComponent(PMXMeshComponent);
    if (pmxMeshComponent) {
      return this.extractPMXMeshRenderData(
        entity,
        pmxMeshComponent,
        transformComponent,
        renderComponent,
      );
    }

    // check if the entity has a GLTF mesh component
    const meshComponent = entity.tryGetComponent(Mesh3DComponent);
    if (meshComponent?.descriptor.type === 'gltf') {
      return this.extractGLTFMeshRenderData(
        entity,
        meshComponent,
        transformComponent,
        renderComponent,
        preload,
      );
    }

    // Fall back to regular mesh component
    return this.extractMeshRenderData(entity, transformComponent, renderComponent);
  }

  private extractGLTFMeshRenderData(
    entity: Entity,
    meshComponent: Mesh3DComponent,
    transformComponent: Transform3DComponent,
    renderComponent: MeshRenderComponent,
    preload: boolean,
  ): RenderData[] {
    const assetResolver = meshComponent.resolveAsset();
    const assetId = meshComponent.descriptor.assetId;
    if (!assetResolver || !assetId) {
      return [];
    }
    const gltfModel = assetResolver.rawData as GLTFModel;
    const entityWorldMatrix = transformComponent.getWorldMatrix(this.entityWorld);
    // Palettes are posed by SkeletalAnimationSystem earlier in this same render tick. A rigid
    // model (a sword carried on a socket) has no skeleton of its own.
    const skeleton = entity.tryGetComponent(SkeletonComponent);
    // A skinned effect mesh's one skin is posed by EffectMeshSystem from the effect's bones
    const effectPalette = entity.tryGetComponent(EffectMeshComponent)?.palette;
    const vfx = entity.tryGetComponent(EntityRenderVfxComponent);
    const animated = entity.tryGetComponent(AnimatedMaterialComponent)?.sampledProperties;
    // An afterimage ghost draws every primitive in its effect's material
    const ghost = entity.tryGetComponent(AfterImageGhostComponent);
    // The weather on the entity this frame (WeatherExposureSystem)
    const environmentEffect = entity.tryGetComponent(WeatherExposureComponent)?.effect;
    // A preload draws what every effect registered on the entity will once it plays
    const vfxPreload = preload && vfx ? entityVfxPreload(vfx) : undefined;
    const vfxKey = preload ? 'preload_vfx' : 'vfx';

    // One renderable per (mesh instance × primitive): each glTF scene node carries its own
    // baked world matrix, composed here with the entity transform. geometryId identifies the
    // shared asset data (same buffers across entities and node instances); uniformKey is the
    // per-instance transform slot — primitives of one instance share it (same matrices).
    const renderData: RenderData[] = [];
    const unseen = preload ? undefined : headAround(entity, this.eyeCamera);
    gltfModel.instances.forEach((instance, instanceIndex) => {
      if (!preload) {
        if (!renderComponent.isInstanceVisible(instanceIndex)) return;
        // A clip may switch the instance's object off (GameObject.m_IsActive)
        if (skeleton && !skeleton.isNodeActive(instance.node)) return;
      }
      const worldMatrix = gltfInstanceWorldMatrix(
        new Float32Array(16),
        entityWorldMatrix,
        instance,
        skeleton,
      );
      const normalMatrix = this.calculateNormalMatrix(worldMatrix);
      const uniformKey = `gltf_${entity.id}_i${instanceIndex}`;
      // One palette per (entity, skin): every primitive of a character shares the upload
      const boneMatrices =
        instance.skinIndex !== undefined
          ? (skeleton?.palettes[instance.skinIndex] ?? effectPalette)
          : undefined;
      const skinKey = boneMatrices ? `gltf_${entity.id}_s${instance.skinIndex}` : undefined;

      const mesh = gltfModel.meshes[instance.meshIndex];
      // The posed weights of a model with a skeleton component, else the mesh's defaults
      const morphWeights = skeleton?.morphWeights[instanceIndex] ?? mesh.weights;
      const instanceVfx = ghost
        ? { override: ghost.override, overlays: [] }
        : drawVfx(
            animated,
            vfx ? instanceEntityVfx(vfx, instanceIndex, vfxPreload?.contributions) : undefined,
          );
      mesh.primitives.forEach((primitive, primitiveIndex) => {
        const material = renderComponent.materialOf(primitive.material);
        // The entity's own triangles of the primitive are a geometry of its own
        const ownGeometry = renderComponent.geometryOf(instanceIndex, primitiveIndex);
        const assetGeometryId = gltfGeometryId(assetId, instance.meshIndex, primitiveIndex);
        const draw: RenderData = {
          entityId: entity.numericId,
          type: 'gltf',
          assetId,
          geometryId: ownGeometry ? `${assetGeometryId}_e${entity.id}` : assetGeometryId,
          geometryData: ownGeometry ?? primitive.geometry,
          uniformKey,
          worldMatrix,
          normalMatrix,
          material: ghost?.material ?? material,
          materialKey: ghost?.materialKey ?? material.materialKey,
          renderOrder: renderComponent.renderOrder,
          castShadow: renderComponent.castShadow,
          shadowOnly: unseen?.has(instanceIndex),
          skinKey,
          boneMatrices,
          morphWeights,
          vfx: instanceVfx && {
            ...instanceVfx,
            key: `${vfxKey}_${entity.id}_i${instanceIndex}_p${primitiveIndex}`,
          },
          environmentEffect,
        };
        if (!vfxPreload) {
          renderData.push(draw);
          return;
        }
        // The draw as it is while no effect plays, then as the effects draw it
        renderData.push({ ...draw, vfx: undefined });
        if (draw.vfx) renderData.push(draw);
        for (const capture of vfxPreload.ghostMaterials) {
          renderData.push({ ...draw, ...capture, vfx: undefined });
        }
      });
    });

    return renderData;
  }

  private extractMeshRenderData(
    entity: Entity,
    transformComponent: Transform3DComponent,
    renderComponent: MeshRenderComponent,
  ): RenderData[] {
    const meshComponent = entity.getComponent<Mesh3DComponent>(Mesh3DComponent.componentName);
    if (!meshComponent) {
      return [];
    }

    // Ensure geometry data is generated
    if (!meshComponent.geometryData) {
      meshComponent.geometryData = this.generateGeometryData(meshComponent);
    }

    // Generate unique geometry ID for caching (include entity ID to avoid conflicts)
    const geometryId = this.generateGeometryId(meshComponent, entity);

    // Get world matrix from transform
    const worldMatrix = transformComponent.getWorldMatrix(new Float32Array(16));

    // Calculate normal matrix (inverse transpose of upper 3x3 world matrix)
    const normalMatrix = this.calculateNormalMatrix(worldMatrix);

    const materialComponent = entity.tryGetComponent(MaterialComponent);
    if (!materialComponent) {
      throw new Error(
        `[WebGPURenderSystem] Entity ${entity.id} draws a procedural mesh without a MaterialComponent`,
      );
    }
    const { material } = materialComponent;

    return [
      {
        entityId: entity.numericId,
        type: 'mesh',
        geometryId,
        geometryData: meshComponent.geometryData,
        uniformKey: `mesh_${entity.id}`,
        worldMatrix,
        normalMatrix,
        material,
        materialKey: material.bindGroupId || material.uniformBufferId || `mesh_mat_${entity.id}`,
        renderOrder: renderComponent.renderOrder,
        castShadow: renderComponent.castShadow,
      },
    ];
  }

  /**
   * Extract render data from PMX mesh component
   */
  private extractPMXMeshRenderData(
    entity: Entity,
    pmxMeshComponent: PMXMeshComponent,
    transformComponent: Transform3DComponent,
    renderComponent: MeshRenderComponent,
  ): RenderData[] {
    const assetDescriptor = pmxMeshComponent.resolveAsset();

    // Check if PMX model is loaded
    if (!pmxMeshComponent.isLoaded() || !assetDescriptor) {
      console.warn('[WebGPURenderSystem] PMX model not loaded:', pmxMeshComponent.assetId);
      return [];
    }

    // Get PMX model data from asset descriptor
    const pmxModel = assetDescriptor.rawData as PMXModel;
    if (!pmxModel || !pmxModel.materials) {
      console.warn('[WebGPURenderSystem] PMX model data not available:', pmxMeshComponent.assetId);
      return [];
    }

    // Get world matrix from transform
    const worldMatrix = transformComponent.getWorldMatrix(new Float32Array(16));

    // Calculate normal matrix (inverse transpose of upper 3x3 world matrix)
    const normalMatrix = this.calculateNormalMatrix(worldMatrix);

    // Extract animation data from entity components
    const morphComponent = entity.tryGetComponent(PMXMorphComponent);
    const boneComponent = entity.tryGetComponent(PMXBoneComponent);

    // Get animation data
    const boneMatrices = boneComponent ? this.extractBoneMatrices(boneComponent) : undefined;
    const morphWeights = morphComponent ? this.extractMorphWeights(morphComponent) : undefined;
    const morphCount = morphComponent ? morphComponent.getMorphCount() : undefined;
    const vertexCount = pmxModel.metadata.vertexCount;

    // Create a renderable for each material
    const renderDataList: RenderData[] = [];

    for (let materialIndex = 0; materialIndex < pmxModel.materials.length; materialIndex++) {
      // Create a unique geometry ID for this material
      const geometryId = `pmx_${pmxMeshComponent.assetId}_${entity.id}_material_${materialIndex}`;

      renderDataList.push({
        entityId: entity.numericId,
        type: 'pmx',
        assetId: pmxMeshComponent.assetId,
        geometryId,
        geometryData: PMX_GEOMETRY,
        uniformKey: `pmx_${entity.id}`,
        worldMatrix: new Float32Array(worldMatrix),
        normalMatrix,
        // The PMX family is decided by PMXMeshComponent; the GPU material is built from the
        // asset by PMXMaterialProcessor, not carried by any component.
        // alphaMode stays 'opaque' because per-material transparency is only known once
        // PMXMaterialProcessor has read the asset, which happens after extract.
        material: pmxMaterialRouting(),
        materialKey: `pmx_${pmxMeshComponent.assetId}_mat_${materialIndex}`,
        renderOrder: renderComponent.renderOrder,
        castShadow: renderComponent.castShadow,
        // Add PMX-specific data
        pmxAssetId: pmxMeshComponent.assetId,
        pmxComponent: pmxMeshComponent,
        materialIndex, // Add material index
        // Add animation data
        boneMatrices,
        morphWeights,
        morphCount,
        vertexCount,
      });
    }

    return renderDataList;
  }

  /**
   * Generate geometry data if not exists
   * TODO: fix GeometryData Array type
   */
  private generateGeometryData(meshComponent: Mesh3DComponent): GeometryData {
    switch (meshComponent.descriptor.type) {
      case 'mesh':
        return GeometryFactory.createGeometryDataByDescriptor(
          meshComponent.descriptor,
          meshComponent.getPrimitiveType(),
        );

      default:
        return GeometryFactory.createGeometryDataByDescriptor(
          meshComponent.descriptor,
          meshComponent.getPrimitiveType(),
        );
    }
  }

  /**
   * Extract bone matrices from bone component
   */
  private extractBoneMatrices(boneComponent: PMXBoneComponent): Float32Array | undefined {
    // Always get bone matrices to ensure morphs are applied correctly
    // This is necessary for proper morph animation
    const boneMatrices = boneComponent.getBoneMatricesArray();

    if (boneComponent.needsGPUUpdate()) {
      boneComponent.markAsUpdated();
    }

    return boneMatrices;
  }

  /**
   * Extract morph weights from morph component
   */
  private extractMorphWeights(morphComponent: PMXMorphComponent): Float32Array | undefined {
    // Only get morph weights if they need updating
    if (!morphComponent.needsWeightsUpdate()) {
      return undefined;
    }

    const morphWeights = morphComponent.getVertexMorphWeights();

    morphComponent.markWeightsAsUpdated();
    return morphWeights;
  }

  /**
 

  /**
   * Generate unique geometry ID for resource caching
   */
  private generateGeometryId(meshComponent: Mesh3DComponent, entity: Entity): string {
    // Create hash based on geometry descriptor and entity ID to ensure uniqueness
    const descriptor = meshComponent.descriptor;
    return `${descriptor.type}_${descriptor?.assetId ?? 'default_asset'}_${entity.id}_${JSON.stringify(descriptor.params)}`;
  }

  /**
   * Calculate normal matrix from world matrix
   * Returns mat4 format for WGSL compatibility
   */
  private calculateNormalMatrix(worldMatrix: mat4): Float32Array {
    // Extract upper 3x3 matrix
    const matrix3x3 = mat3.fromMat4(this.scratchMat3, worldMatrix);

    // Calculate inverse transpose for normal transformation; a singular matrix keeps identity
    const normalMatrix3 = mat3.identity(this.scratchNormal3);
    mat3.invert(normalMatrix3, matrix3x3);
    mat3.transpose(normalMatrix3, normalMatrix3);

    // Fill the top-left 3x3 of the mat4 with the mat3, rest is identity (WGSL takes a mat4)
    const normalMatrix4 = new Float32Array(16);
    for (let column = 0; column < 3; column++) {
      for (let row = 0; row < 3; row++) {
        normalMatrix4[column * 4 + row] = normalMatrix3[column * 3 + row];
      }
    }
    normalMatrix4[15] = 1;
    return normalMatrix4;
  }

  /**
   * Find the active camera entity
   */
  private findActiveCamera(): Entity | undefined {
    // First try to find entity with ActiveCameraTag
    const camerasWithTag = this.world.getEntitiesByCondition(
      (entity) =>
        entity.hasComponent(Camera3DComponent.componentName) &&
        entity.hasComponent(ActiveCameraTag.componentName),
    );

    if (camerasWithTag.length > 0) {
      return camerasWithTag[0];
    }

    // Fallback to first camera entity
    const allCameras = this.world.getEntitiesByCondition((entity) =>
      entity.hasComponent(Camera3DComponent.componentName),
    );

    return allCameras.length > 0 ? allCameras[0] : undefined;
  }

  /**
   * Prepare camera data for rendering
   */
  private prepareCameraData(): CameraData {
    if (!this.activeCameraEntity) {
      this.activeCameraEntity = this.findActiveCamera();
    }

    if (!this.activeCameraEntity) {
      throw new Error('No active camera entity found');
    }

    const cameraComponent = this.activeCameraEntity.getComponent<Camera3DComponent>(
      Camera3DComponent.componentName,
    );
    const transformComponent = this.activeCameraEntity.getComponent<Transform3DComponent>(
      Transform3DComponent.componentName,
    );

    if (!cameraComponent || !transformComponent) {
      throw new Error('Camera or transform component not found');
    }

    const position = transformComponent.getPosition();
    const target = cameraComponent.getTarget();
    const up = cameraComponent.getUp();
    // The render target's own aspect, not the element's: they agree only while the canvas
    // is in sync, and a mismatch is what stretches the picture during a resize.
    const aspectRatio = this.canvas.width / this.canvas.height;
    // The lens reports the frame's aspect, so what reads it (picking, an orthographic extent,
    // a zoom toward the cursor) agrees with the picture
    cameraComponent.setAspectRatio(aspectRatio);

    // Calculate view matrix
    const viewMatrix = mat4.create();
    mat4.lookAt(viewMatrix, position, target, up);
    if (mat4.invert(this.unshaken, cameraComponent.shake)) {
      mat4.multiply(viewMatrix, this.unshaken, viewMatrix);
    }

    // Calculate projection matrix
    const projectionMatrix = mat4.create();
    if (cameraComponent.projectionMode === 'perspective') {
      perspectiveProjection(
        projectionMatrix,
        (cameraComponent.fov * Math.PI) / 180,
        aspectRatio,
        cameraComponent.near,
        cameraComponent.far,
      );
    } else {
      const bounds = cameraComponent.viewBounds;
      orthographicProjection(
        projectionMatrix,
        bounds.left,
        bounds.right,
        bounds.bottom,
        bounds.top,
        cameraComponent.near,
        cameraComponent.far,
      );
    }

    // Calculate combined matrices
    const viewProjectionMatrix = mat4.create();
    mat4.multiply(viewProjectionMatrix, projectionMatrix, viewMatrix);

    const inverseViewMatrix = mat4.create();
    mat4.invert(inverseViewMatrix, viewMatrix);

    const inverseProjectionMatrix = mat4.create();
    mat4.invert(inverseProjectionMatrix, projectionMatrix);

    // Calculate camera vectors
    const forward: Vec3 = [
      target[0] - position[0],
      target[1] - position[1],
      target[2] - position[2],
    ];
    const forwardLength = Math.sqrt(forward[0] ** 2 + forward[1] ** 2 + forward[2] ** 2);
    if (forwardLength > 0) {
      forward[0] /= forwardLength;
      forward[1] /= forwardLength;
      forward[2] /= forwardLength;
    }

    // Calculate right vector: right = forward × up
    const right: Vec3 = [
      forward[1] * up[2] - forward[2] * up[1],
      forward[2] * up[0] - forward[0] * up[2],
      forward[0] * up[1] - forward[1] * up[0],
    ];
    const rightLength = Math.sqrt(right[0] ** 2 + right[1] ** 2 + right[2] ** 2);
    if (rightLength > 0) {
      right[0] /= rightLength;
      right[1] /= rightLength;
      right[2] /= rightLength;
    }

    // Update camera component matrices (cache for shader)
    cameraComponent.setViewMatrix(new Float32Array(viewMatrix));
    cameraComponent.setProjectionMatrix(new Float32Array(projectionMatrix));
    cameraComponent.setViewProjectionMatrix(new Float32Array(viewProjectionMatrix));

    return {
      viewMatrix: new Float32Array(viewMatrix),
      projectionMatrix: new Float32Array(projectionMatrix),
      viewProjectionMatrix: new Float32Array(viewProjectionMatrix),
      inverseViewMatrix: new Float32Array(inverseViewMatrix),
      inverseProjectionMatrix: new Float32Array(inverseProjectionMatrix),
      position: [position[0], position[1], position[2]],
      target: [target[0], target[1], target[2]],
      forward,
      up: [up[0], up[1], up[2]], // copy it
      right,
      fov: cameraComponent.projectionMode === 'perspective' ? cameraComponent.fov : undefined,
      aspect: aspectRatio,
      near: cameraComponent.near,
      far: cameraComponent.far,
      focus: cameraComponent.projectionMode === 'perspective' ? cameraComponent.focus : undefined,
    };
  }
}

// The material state of one draw: the clip-driven properties, then the entity render VFX
// writes over them
function drawVfx(
  animated: RenderMaterialOverride | undefined,
  vfx: Omit<RenderEntityVfx, 'key'> | undefined,
): Omit<RenderEntityVfx, 'key'> | undefined {
  if (!animated) return vfx;
  const override = emptyWrites();
  mergeWrites(override, animated);
  if (vfx?.override) mergeWrites(override, vfx.override);
  return { override, overlays: vfx?.overlays ?? [] };
}
