import type { VfxVertexStream } from '../../assets/vfx/types';
import type { FrameData, LightData, RenderMaterialOverride } from '../../frame/types';
import type { FamilyMaterialDescriptor, MaterialPipelineFacts } from '../../material/types';
import type { MaterialSource } from './MaterialBinder';
import type { MaterialDepthFacts } from './pipeline/types';
import type { ShaderModule } from './shaders/types/shader';
import type { DrawItem } from '../renderer/frame/DrawListBuilder';
import type { DrawItemEncoding } from '../renderer/frame/encodeDrawItems';

/** The forward walk a material's main draw joins. */
export type DrawWalk = 'opaque' | 'transparent' | 'distortion' | 'afterDistortion' | 'late';

/** Where a family material's draws go in the forward pass. */
export interface MaterialDrawRoute {
  /** The walk of the main draw; none: the material has no main draw. */
  walk?: DrawWalk;
  /** Stencil reference the draws run with; none leaves the pass's current reference. */
  stencilRef?: number;
  /** Rank inside the opaque walk after renderOrder, lower first. */
  opaqueRank?: number;
  /** Render-queue priority inside a transparent walk, higher on top. */
  sortPriority?: number;
  /** The family stage's draw lists the renderable also joins (ids the stage defines). */
  stageLists?: readonly string[];
}

/** A family stage's draws of one frame, by list id, each in state-cost order. */
export type FamilyStageDraws = ReadonlyMap<string, DrawItem[]>;

/**
 * The points of the forward pass where a family stage encodes: before the opaque walk, after
 * the opaque walk and the instance batches (the opaque depth complete), and after the
 * transparent walk.
 */
export type ForwardAnchor = 'beforeOpaque' | 'afterOpaque' | 'afterTransparent';

/**
 * What a family's forward stage draws with: the forward pass's bind group convention, targets
 * and draw encoding.
 *
 * The group-3 bind group carries the per-frame shading globals (the prepass depth texture, the
 * scene lighting, the debug view). It is rebuilt whenever that texture is recreated, so it is
 * renderer-owned lifecycle state reached through a closure, not a service.
 */
export interface ForwardStageGlobals {
  getFrameBindGroup(): GPUBindGroup;
  /** A stage pipeline's layout: time (0), transforms (1), the family's `group2`, shading frame (3). */
  pipelineLayout(group2: GPUBindGroupLayout, label: string): GPUPipelineLayout;
  colorFormat(): GPUTextureFormat;
  depthStencilFormat(): GPUTextureFormat;
  /** Encodes prepared items (geometry and group 2 resolved) under the shading frame group. */
  encodeItems(
    renderPass: GPURenderPassEncoder,
    items: readonly DrawItem[],
    frameData: FrameData,
    encoding?: DrawItemEncoding,
  ): void;
}

/**
 * The clip that keeps a family's depth-only draw to the pixels its color draw keeps (a dissolve).
 * The depth-only passes splice its WGSL — `depth_clip` and what it reads — after the
 * renderer's `DepthClipVertexOutput` (shaders/passes/depth_clip_types.wgsl), and bind its group
 * (DEPTH_CLIP_GROUP) under `layout`.
 */
export interface FamilyDepthClip {
  applies(material: MaterialPipelineFacts): boolean;
  wgsl(): string;
  layout(): GPUBindGroupLayout;
  bind(source: MaterialSource): GPUBindGroup;
}

/**
 * The alpha test of a family's shadow casters, bound under the shadow pass's own cutout layout
 * (group 2, shadingResources getOrCreateCharacterShadowCutoutBindGroupLayout).
 */
export interface FamilyShadowCutout {
  applies(material: MaterialPipelineFacts): boolean;
  bind(source: MaterialSource): GPUBindGroup;
}

/**
 * A family's materials in the renderer's depth-only passes: the depth prepass (the scene depth
 * the shading samples) and the character shadow map. Membership is the family's; so are the
 * clip and the cutout, where its materials have them — without them every member draws solid.
 */
export interface FamilyDepthHooks {
  inDepthPrepass(material: MaterialPipelineFacts): boolean;
  castsCharacterShadow(material: MaterialPipelineFacts): boolean;
  readonly cutout?: FamilyShadowCutout;
  readonly clip?: FamilyDepthClip;
}

/**
 * A family's share of the punctual light buffer (shading frame group, binding 3). A record is the
 * light (position and range, color, spot cone), which the renderer writes, and two shading rows
 * (`shading0`, `shading1` of core/uniforms.wgsl PunctualLight) the family writes and its shaders
 * read: what the family's shading takes of the light beyond the light itself (FamilyLightData).
 */
export interface FamilyLightHooks {
  /**
   * Whether the family shades with a point or spot light, and the multiplier on its color x
   * intensity x weight if so; undefined leaves the light out of the buffer.
   */
  lightScale(light: LightData): number | undefined;
  /** The light's two shading rows: eight floats at `out[at]`. */
  packShading(light: LightData, out: Float32Array, at: number): void;
}

/**
 * A family's own draws inside the forward pass: re-draws of its renderables with pipelines of
 * its own (hulls, overlays, pre-draws), encoded at the anchors. What it draws at an anchor, and
 * in which order, is the family's; it binds its own pipelines, groups and stencil reference.
 */
export interface FamilyForwardStage {
  /** Compile what these draws need, off the frame. */
  preload(draws: FamilyStageDraws): Promise<void>;
  /** Resolve this frame's GPU resources, before the pass begins. */
  prepare(draws: FamilyStageDraws): Promise<void>;
  encode(
    anchor: ForwardAnchor,
    renderPass: GPURenderPassEncoder,
    draws: FamilyStageDraws,
    frameData: FrameData,
  ): void;
}

/**
 * A material family the renderer draws without defining it: its materials (`materialType`), the
 * shaders they draw with and how they reach the GPU. Handed to the renderer once, when it is
 * created (RendererExtensions); the renderer asks the family wherever it meets one of its
 * materials or shader ids.
 *
 * A family's pipelines draw glTF-layout geometry (vertexLayouts createGltfVertexBufferLayout)
 * with bind groups 0 (time) and 1 (transform) as every pipeline's, 2 the family's material
 * group and 3 the renderer's per-frame shading globals.
 */
export interface MaterialFamily {
  /** The `materialType` of the family's materials. */
  readonly materialType: string;

  /** Whether a shader id names one of the family's shaders. */
  ownsShaderId(id: string): boolean;
  /** A material's depth write, depth comparison and stencil role. */
  pipelineFacts(material: MaterialPipelineFacts): MaterialDepthFacts;
  /** The stencil half of a depth-stencil state, for a stencil role `pipelineFacts` named. */
  stencilState(stencil: string): Partial<GPUDepthStencilState>;
  /** Group 2 of a pipeline drawing with one of the family's shaders. */
  materialLayout(shaderId: string): GPUBindGroupLayout;
  /** Group 2 of a material's draws, its uniforms written for this frame. */
  bindMaterial(source: MaterialSource): GPUBindGroup;
  /**
   * The shader a particle batch of a family material draws with, given its vertex streams; none
   * if the family's materials draw no particles.
   */
  particleShaderId?(material: MaterialPipelineFacts, streams: readonly VfxVertexStream[]): string;

  /**
   * Where a material's draws go. A particle batch of the material draws in the transparent
   * walk of the route's phase (an opaque walk reads as the main transparent one), and joins no
   * stage list.
   */
  route(material: MaterialPipelineFacts): MaterialDrawRoute;
  /** The family's forward stage, created once per renderer; none if it has no draws of its own. */
  createForwardStage?(globals: ForwardStageGlobals): FamilyForwardStage;
  /** The family's materials in the depth-only passes; none if they draw in neither. */
  readonly depth?: FamilyDepthHooks;
  /** The punctual lights the family shades with; none if it takes none. */
  readonly lights?: FamilyLightHooks;
  /**
   * The textures the family's unbound slots read beyond the renderer's own defaults: 1x1
   * rgba8unorm texels by texture id, created with the renderer. The ids share the renderer's
   * texture namespace.
   */
  readonly defaultTextures?: Readonly<Record<string, FamilyDefaultTexel>>;

  /**
   * A material of the family under a runtime property override (an entity VFX, an effect
   * clip's material curves): a material of its own, identified by `materialKey`.
   * `textureAssetId` maps an override texture URL to its registered asset; undefined keeps the
   * material's own texture. What of the override the material does not apply goes to `report`,
   * once per `id`. None: the family's materials take no overrides.
   */
  applyOverride?(
    material: FamilyMaterialDescriptor,
    override: RenderMaterialOverride,
    materialKey: string,
    textureAssetId: (url: string) => string | undefined,
    report: (id: string, message: string) => void,
  ): FamilyMaterialDescriptor;

  /** The family's fixed shader modules, registered with the renderer's catalog. */
  shaderModules(): ShaderModule[];
  /** A module for an id the catalog does not list; undefined if the id is not the family's. */
  deriveShaderModule(id: string): ShaderModule | undefined;
  /**
   * A shader fragment of the family: one of its .wgsl files, or one it generates on demand;
   * undefined if the path is not the family's. Its paths share the key space of the renderer's
   * own fragments (relative to shaders/), which `lookup` reads.
   */
  shaderFragment(path: string, lookup: (path: string) => string | undefined): string | undefined;
}

/**
 * Shaders another package supplies for the renderer's own material kinds: modules a material
 * picks by `customShaderId`, drawn through the standard material group like the renderer's own
 * shaders, and the .wgsl files they are made of. Unlike a family, a library defines no material
 * and binds nothing.
 */
export interface ShaderLibrary {
  /** The library's shader modules, registered with the renderer's catalog. */
  shaderModules(): ShaderModule[];
  /**
   * One of the library's .wgsl files; undefined if the path is not the library's. Its paths
   * share the key space of the renderer's own fragments.
   */
  shaderFragment(path: string): string | undefined;
}

/** A default texture's one texel, as rgba8unorm bytes. */
export type FamilyDefaultTexel = readonly [number, number, number, number];

/** What a renderer is created with beyond the device and canvas. */
export interface RendererExtensions {
  readonly materialFamilies?: readonly MaterialFamily[];
  readonly shaderLibraries?: readonly ShaderLibrary[];
}

/** The material families of one renderer, and the shader libraries it was given. */
export class MaterialFamilies {
  private readonly byType = new Map<string, MaterialFamily>();

  constructor(
    readonly all: readonly MaterialFamily[] = [],
    private readonly libraries: readonly ShaderLibrary[] = [],
  ) {
    for (const family of all) {
      if (this.byType.has(family.materialType)) {
        throw new Error(`Material family '${family.materialType}' is registered twice`);
      }
      this.byType.set(family.materialType, family);
    }
  }

  /** The family of a material type, or undefined for the renderer's own families. */
  of(materialType: string): MaterialFamily | undefined {
    return this.byType.get(materialType);
  }

  /** The family whose shader an id names, or undefined for the renderer's own shaders. */
  forShaderId(id: string | undefined): MaterialFamily | undefined {
    return id === undefined ? undefined : this.all.find((family) => family.ownsShaderId(id));
  }

  /** The family that shades with a light, and its scale; undefined if none takes it. */
  takeLight(light: LightData): { hooks: FamilyLightHooks; scale: number } | undefined {
    for (const family of this.all) {
      const scale = family.lights?.lightScale(light);
      if (scale !== undefined) return { hooks: family.lights!, scale };
    }
    return undefined;
  }

  /** The families' default textures; one id two families declare must hold the same texel. */
  defaultTextures(): ReadonlyMap<string, FamilyDefaultTexel> {
    const textures = new Map<string, FamilyDefaultTexel>();
    for (const family of this.all) {
      for (const [id, texel] of Object.entries(family.defaultTextures ?? {})) {
        const known = textures.get(id);
        if (known && known.some((value, i) => value !== texel[i])) {
          throw new Error(`Default texture '${id}' is declared with two different texels`);
        }
        textures.set(id, texel);
      }
    }
    return textures;
  }

  shaderModules(): ShaderModule[] {
    return [
      ...this.all.flatMap((family) => family.shaderModules()),
      ...this.libraries.flatMap((library) => library.shaderModules()),
    ];
  }

  deriveShaderModule(id: string): ShaderModule | undefined {
    for (const family of this.all) {
      const module = family.deriveShaderModule(id);
      if (module) return module;
    }
    return undefined;
  }

  shaderFragment(path: string, lookup: (path: string) => string | undefined): string | undefined {
    for (const family of this.all) {
      const source = family.shaderFragment(path, lookup);
      if (source !== undefined) return source;
    }
    for (const library of this.libraries) {
      const source = library.shaderFragment(path);
      if (source !== undefined) return source;
    }
    return undefined;
  }
}
