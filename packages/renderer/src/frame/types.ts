import type { ClothRig } from '@animation/cloth/cloth';
import { mat4, type ReadonlyMat4 } from 'gl-matrix';
import { GLTFMaterial } from '../assets/GltfModel';
import { VfxVertexStream } from '../assets/vfx/types';
import type { FactoryJob, InstanceStream } from './factory';
import type { FieldJob, FieldMedium } from './fields';
import { GeometryData } from '../geometry/GeometryFactory';
import type { FlowMaterial } from '../material/flow';
import type { IconMaterial } from '../material/icon';
import type { ProceduralMaterial } from '../material/procedural';
import {
  FamilyMaterialDescriptor,
  PMXMaterialRouting,
  WebGPUMaterialDescriptor,
} from '../material/types';
import { Vec3 } from '../types/base';
import { AssetDescriptor, AssetType } from '../webGPU/core/AssetRegistry';
import { GlobalUniforms, ViewportData } from '../webGPU/types';

// The renderer's input contract: everything it consumes per frame is plain
// data (or a narrow capability interface), never a live ECS entity/component.

export interface CameraData {
  // Transform matrices for vertex transformations
  viewMatrix: Float32Array; // Transforms world space to camera/view space
  projectionMatrix: Float32Array; // Transforms view space to clip space
  viewProjectionMatrix: Float32Array; // Combined matrix: projection * view
  inverseViewMatrix: Float32Array; // Transforms camera space back to world space
  inverseProjectionMatrix: Float32Array; // Transforms clip space back to view space

  // Camera spatial information
  position: Vec3; // Camera position in world space
  target: Vec3; // The point the camera looks at: what the view frames
  forward: Vec3; // Direction the camera is looking (normalized)
  up: Vec3; // Camera's up direction (normalized)
  right: Vec3; // Camera's right direction (normalized)

  // Projection parameters
  fov?: number; // Field of view in degrees (perspective only)
  aspect: number; // Aspect ratio (width/height)
  near: number; // Near clipping plane distance
  far: number; // Far clipping plane distance

  // The lens' focus (perspective only); absent, everything is sharp
  focus?: CameraFocus;
}

/** How what the camera sees is blurred by its distance: as a lens does, or over a range. */
export type CameraFocus = LensFocus | RangeFocus;

/**
 * Where a lens is focused and how much it blurs what lies off it. A point at a depth d is drawn
 * as a disc |1 − distance / d| times `blur` across.
 */
export interface LensFocus {
  // World units along the view
  distance: number;
  // The diameter of the disc a point infinitely far away is drawn as, as a share of the
  // picture's height
  blur: number;
}

/**
 * `near` is blurred most up to its start and sharp from its end on; `far` is sharp up to its start
 * and blurred most from its end on. An end left out blurs nothing.
 */
export interface RangeFocus {
  near?: BlurRange;
  far?: BlurRange;
  distance?: undefined;
  blur?: undefined;
}

export interface BlurRange {
  // World units along the view, the start the nearer of the two
  start: number;
  end: number;
  // The radius of the disc a point is drawn as where it is blurred most, as a share of the
  // picture's height
  radius: number;
}

export enum LightType {
  AMBIENT = 'ambient',
  DIRECTIONAL = 'directional',
  POINT = 'point',
  SPOT = 'spot',
}

/**
 * What a material family's shading reads of a light beyond the light itself, one optional field
 * per family. Empty here: a family adds its field by declaration merging, as its materials join
 * FamilyMaterialDescriptors, and packs it into the punctual light buffer (FamilyLightHooks).
 */
export interface FamilyLightData {}

/**
 * The inputs a stylized character shading takes of a light, as its family's light hooks pack
 * them: which of its light formulas applies (`type`), that formula's parameter row, the distance
 * falloff exponent and the specular multiplier. What each means is the family's.
 */
export interface LightShading {
  type: number;
  params: readonly [number, number, number, number];
  falloffExponent: number;
  specularIntensity: number;
}

/** What a light carries beside the light itself for the families' shading. */
export type LightShadingData = Pick<BaseLightData, 'shading' | keyof FamilyLightData>;

export interface BaseLightData extends Partial<FamilyLightData> {
  type: LightType;
  color: Vec3; // Linear RGB, before intensity
  intensity: number;
  // The share of the light that is on (a light group's cross-fade); scales everything the
  // light contributes
  weight: number;
  castShadow: boolean;
  // Lights the Default Lit surfaces (the scenery) too, not only the material family that takes it
  lightsScenery?: boolean;
  shading?: LightShading;
}

export interface DirectionalLightData extends BaseLightData {
  type: LightType.DIRECTIONAL;
  direction: Vec3; // World space, the way the light shines
  shadowMapSize?: number;
  shadowBias?: number;
}

export interface PointLightData extends BaseLightData {
  type: LightType.POINT;
  position: Vec3; // World space
  range: number; // Unscaled by the light's world transform: the units it was authored in
}

export interface SpotLightData extends BaseLightData {
  type: LightType.SPOT;
  position: Vec3;
  direction: Vec3;
  innerCone: number; // Full apex angle, degrees
  outerCone: number; // Full apex angle, degrees
  range: number;
}

export type LightData = DirectionalLightData | PointLightData | SpotLightData;

/**
 * Capability interface for PMX renderables: whatever produced the RenderData
 * must be able to resolve the registered asset descriptor. This is the only
 * behavior the renderer needs from the ECS side — it must never receive the
 * component itself.
 */
export interface PMXAssetSource {
  resolveAsset<T extends AssetType>(): AssetDescriptor<T> | null;
}

// core render data - replace direct Entity passing
export interface RenderData {
  // Entity information
  entityId: number; // Entity numeric ID for animation and other systems

  type: 'gltf' | 'pmx' | 'mesh';

  // The registered asset the draw's geometry and material come from (absent for a procedural
  // mesh). The GPU copies keyed by geometryId and materialKey live as long as that asset is
  // registered; those of a draw without one, as long as its entity (resourceGraph.ts).
  assetId?: string;

  // Geometry information
  // Identifies the geometry DATA: renderables drawing the same vertex/index data share one
  // geometryId so GPU buffers are created once (SmartResource caches by this key).
  geometryId: string;
  geometryData: GeometryData;

  // Identifies the DRAW INSTANCE: keys the per-object MVP uniform buffer/bind group, so it
  // must be unique per world matrix per frame (all queue.writeBuffer calls land before the
  // frame's submit — sharing a key across different matrices is last-write-wins). Renderables
  // with identical matrices (e.g. primitives of one glTF node) may share it.
  uniformKey: string;

  // Transform information
  worldMatrix: mat4;
  normalMatrix: mat4; // normal transformation matrix (mat4 for WGSL compatibility)

  // Material information
  material: WebGPUMaterialDescriptor | PMXMaterialRouting | GLTFMaterial | FamilyMaterialDescriptor;
  // Identifies the MATERIAL identity: keys material uniform-buffer/bind-group caches, so
  // renderables sharing one material (glTF document-level materials, PMX per-index materials)
  // share GPU material resources.
  materialKey: string;

  // render control
  renderOrder: number; // render order
  castShadow: boolean;
  // Casts its shadow but is not drawn to the camera: the head a first-person camera stands in
  shadowOnly?: boolean;

  // PMX model specific (optional)
  pmxAssetId?: string;
  pmxComponent?: PMXAssetSource;
  materialIndex?: number; // Material index for PMX models

  // Identifies the SKIN INSTANCE: keys the joint-palette storage buffer, so every primitive
  // posed by one skeleton (all 12 meshes of a character) shares a single per-frame upload.
  // Set together with boneMatrices; absent renderables bind the shared identity palette.
  skinKey?: string;

  // Animation data (optional)
  boneMatrices?: Float32Array; // Bone transformation matrices
  // Morph weights. glTF: the mesh instance's, uploaded per uniformKey and applied in the
  // vertex stage against the geometry's targets (core/gltf_morphing.wgsl); PMX: its morph compute
  morphWeights?: Float32Array;
  morphCount?: number; // Actual morph count for shader
  vertexCount?: number; // Vertex count for morph data layout

  // Entity render VFX playing on this draw (a weapon's appear dissolve, an overlay fading out)
  vfx?: RenderEntityVfx;
  // Weather on this draw; absent: dry
  environmentEffect?: RenderEnvironmentEffect;
}

/**
 * The weather on a draw's entity (the character environment effect, per-draw data
 * `unity_Float4x5_Param2`): how hard it is rained on, soaked up to a waterline, soaked all over
 * and snowed on, each 0..1. The HGRP character shading wets and snows the surface from these
 * (shaders/lighting/hgrp_weather.wgsl); a draw without them is dry.
 */
export interface RenderEnvironmentEffect {
  rain: number;
  // Soaked below `waterlineY` (world height)
  wet: number;
  wetGlobal: number;
  snow: number;
  waterlineY: number;
}

/**
 * Material state an entity render VFX puts on a draw, in the material's own terms: shader keywords
 * enabled and material properties set by their HLSL names (Unity's material instance /
 * MaterialPropertyBlock writes). Colors are linear. Properties not named keep the material's
 * own values.
 */
export interface RenderMaterialOverride {
  keywords: readonly string[];
  floats: Readonly<Record<string, number>>;
  vectors: Readonly<Record<string, readonly [number, number, number, number]>>;
  // Property name -> texture URL
  textures: Readonly<Record<string, string>>;
  // Whether an override's texture is sampled as sRGB, by property; absent, as the property's slot is
  textureSrgb?: Readonly<Record<string, boolean>>;
}

/** An extra material drawn over a draw's geometry (an additive-material entity VFX). */
export interface RenderOverlay {
  // Material identity, as RenderData.materialKey
  materialKey: string;
  material: FamilyMaterialDescriptor;
  override: RenderMaterialOverride;
}

export interface RenderEntityVfx {
  // Identity of this draw's VFX state, unique per draw instance: keys whatever the renderer
  // caches per overridden material (its parameters change every frame)
  key: string;
  // Applied to the draw's own material
  override?: RenderMaterialOverride;
  // Drawn after the draw, over the same geometry and pose, in this order
  overlays: readonly RenderOverlay[];
}

// Per-particle instance record of a ParticleBatch, float32, world space. The simulation
// writes it, the particle draw binds it as a per-instance vertex buffer.
export const PARTICLE_INSTANCE = {
  position: 0, // vec3
  size: 3, // vec3; billboards read xy
  rotation: 6, // vec3, radians; billboards read z (roll)
  agePercent: 9, // age / lifetime, 0..1
  color: 10, // vec4, linear RGB, straight alpha
  velocity: 14, // vec3, world space (stretched billboards)
  frame: 17, // texture-sheet frame index (fractional: the blend to the next frame)
  custom1: 18, // vec4
  custom2: 22, // vec4
  random: 26, // stable per particle, 0..1
} as const;
export const PARTICLE_INSTANCE_FLOATS = 28;

// A trail batch (mode 'trail') draws one quad per trail segment, from point A to point B, in
// the same record: the fields below reuse PARTICLE_INSTANCE offsets. Widths are full widths,
// tangents unit directions along the trail at each end (equal on both sides of a shared
// point, so consecutive segments meet), u is the texture coordinate along the trail. A batch
// with 'view' alignment turns each quad about the trail to face the camera, centred on it; one
// with 'local' alignment spans the tangent fields' direction instead (the width's direction
// at each end), the trail `anchor` of the way across.
export const TRAIL_SEGMENT = {
  start: PARTICLE_INSTANCE.position, // vec3, A
  end: PARTICLE_INSTANCE.velocity, // vec3, B
  width: PARTICLE_INSTANCE.size, // vec2: at A, at B
  anchor: PARTICLE_INSTANCE.size + 2,
  startTangent: PARTICLE_INSTANCE.rotation, // vec3
  endTangent: PARTICLE_INSTANCE.custom2, // vec3
  startU: PARTICLE_INSTANCE.agePercent,
  endU: PARTICLE_INSTANCE.frame,
  startColor: PARTICLE_INSTANCE.color, // vec4, linear RGB, straight alpha
  endColor: PARTICLE_INSTANCE.custom1, // vec4
} as const;

export type ParticleRenderMode =
  | 'billboard'
  | 'stretched'
  | 'horizontal'
  | 'vertical'
  | 'mesh'
  | 'trail';

// One particle system's live particles for this frame: one instanced draw.
export interface ParticleBatch {
  // Instance-buffer cache identity: one per (effect instance, system)
  batchKey: string;
  // The effect entity's numeric id, whose removal releases what batchKey keys; negative for a
  // preload's batches, which nothing releases
  entityId: number;
  // Material identity, as RenderData.materialKey
  materialKey: string;
  material: WebGPUMaterialDescriptor | FamilyMaterialDescriptor;
  // Material properties set on this batch alone this frame (an effect clip's material curves
  // on the system's renderer); the renderer draws it with a material derived for the batch
  override?: RenderMaterialOverride;
  mode: ParticleRenderMode;
  // mode === 'mesh': the particle mesh — its geometry identity (keys the GPU buffers, as
  // RenderData.geometryId) and its data, from which the renderer creates them on first use
  meshGeometryId?: string;
  meshGeometry?: GeometryData;
  alignment: 'view' | 'world' | 'local' | 'facing' | 'velocity';
  pivot: [number, number, number];
  flip: [number, number, number];
  lengthScale: number;
  velocityScale: number;
  // mode === 'billboard': the smallest and largest a particle is drawn, in fractions of the
  // viewport's larger extent at its depth; absent: drawn at its own size
  screenSize?: [number, number];
  // Texture-sheet grid; [1, 1] when the system has no texture-sheet animation
  sheetTiles: [number, number];
  // The renderer's vertex streams (Unity's ParticleSystemRenderer stream list, in order): what
  // an effect shader's TEXCOORDs carry. Unity's default is position, normal, color, uv.
  vertexStreams: VfxVertexStream[];
  count: number;
  instances: Float32Array; // count × PARTICLE_INSTANCE_FLOATS
  // Transparent ordering, as Unity: sortingOrder, then camera distance biased by sortingFudge
  // (added to the distance — a lower fudge draws later, over what it overlaps)
  sortingOrder: number;
  sortingFudge: number;
  center: [number, number, number]; // world-space bounds center for the distance key
  // The system's world matrix (local alignment, mesh particles in local space)
  worldMatrix: mat4;
}

// Per-instance record of an InstanceBatch, float32: the instance's world matrix as the three
// rows of an affine transform (its linear part a rotation times a uniform scale: normals are
// carried by it unnormalized), then four floats of per-instance parameters. params.x selects the
// batch atlas's cell, row-major from the top left; negative for none (a procedural material's:
// the instance's seed, an integer). params.y is the frame of
// the batch's vertex animation, a fractional row of its texture (an icon's: how far a
// camera-facing quad moves toward the camera, IconMaterial), or a tinted batch's instance's
// colour (sRGB 0xRRGGBB, exact in a float32). params.zw is the colour of the
// red channel of the batch's emission (encodeInstanceEmission).
export const MESH_INSTANCE = {
  row0: 0, // vec4
  row1: 4, // vec4
  row2: 8, // vec4
  params: 12, // vec4
} as const;
export const MESH_INSTANCE_FLOATS = 16;

/**
 * A linear HDR colour as MESH_INSTANCE params.zw: z its hue, 8 bits a channel packed into an
 * integer (exact in a float32), w its brightest channel.
 */
export function encodeInstanceEmission(r: number, g: number, b: number): [number, number] {
  const peak = Math.max(r, g, b);
  if (peak <= 0) return [0, 0];
  const byte = (channel: number) => Math.round((channel / peak) * 255);
  return [byte(r) * 65536 + byte(g) * 256 + byte(b), peak];
}

// How a glTF material's batch emits from its emissive map: the map's red channel in each
// instance's colour (MESH_INSTANCE params.zw), its green and blue channels in the batch's
export interface InstanceEmission {
  uvSet: 0 | 1;
  // Linear HDR colours of the green and blue channels; black when absent
  green?: [number, number, number];
  blue?: [number, number, number];
  // How the green and blue glow fades where the surface is seen at an angle, as light from beneath
  // it does: by this power of n·v. 0 when absent
  falloff?: number;
  // Multiplied by the surface's base colour
  albedo: boolean;
  // Kept as authored through the post pass's exposure
  ignoreExposure: boolean;
}

/**
 * What surrounds a batch that stands in a room of its own, in place of the scene's key light and
 * environment: the light of the room as a reflection probe saw it. The local lights (LightData
 * `lightsScenery`) are not in it.
 */
export interface InstanceSurroundings {
  // A registered cubemap, its levels prefiltered as the baked environment's are
  reflection: string;
  // World space: where the probe stands, and the box its reflections are projected onto (absent:
  // they are infinitely far)
  center: Vec3;
  box?: { min: Vec3; max: Vec3 };
  intensity: number;
  /**
   * The irradiance a white surface reflects, as second order spherical harmonics: the rows
   * (r g b of) `dot(row, (n, 1))`, then (r g b of) `dot(row, (xy, yz, zz, zx))`, then the r g b
   * factors of xx - yy.
   */
  irradiance: Float32Array; // 7 × vec4
}

/**
 * The indirect light baked at every place of a set, in place of the scene's one environment: how it
 * is spread over the set, and its colour. How bright it is as a whole stays the scene's ambient
 * intensity. The key light and the local lights are not in it. Past its probes the scene's
 * environment lights as it does elsewhere.
 */
export interface InstanceIrradiance {
  /**
   * A registered 3D texture, RGBA half floats, `size` probes in x and y and three times `size` in z:
   * the red, green and blue channels' slabs one after the other. A probe holds per channel the
   * irradiance of a white surface facing n, along the volume's axes, as `dot(rgba, (n, 1))`.
   */
  texture: string;
  size: Vec3;
  // World space to probes along the volume's axes, the first at 0; the irradiance is along them too
  toCells: ReadonlyMat4;
  // The irradiance, by luminance, that stands for the scene's ambient intensity
  reference: number;
}

// A texture of equal cells over a batch's base color, laid onto the mesh's second UV set: one
// mesh showing a different picture per instance (an item's icon on a crate)
export interface InstanceAtlas {
  texture: string;
  columns: number;
  rows: number;
}

// Where a batch's instance records come from: uploaded from the CPU every frame it is drawn (as
// a particle batch's are); uploaded once and kept on the GPU (static: the producer replaces the
// array, never writes into it, when what it holds changes, and may draw only its first count); a stream a compute stage writes,
// drawn indirectly; or one range of a cull set, of which each view draws what it sees
export type InstanceRecords =
  | { kind: 'upload'; count: number; data: Float32Array } // count × MESH_INSTANCE_FLOATS
  | { kind: 'static'; count: number; data: Float32Array } // ≥ count × MESH_INSTANCE_FLOATS, all uploaded
  | { kind: 'stream'; stream: InstanceStream; draw: number }
  | { kind: 'culled'; set: InstanceCullSet; draw: number };

/**
 * Static instances of several batches, uploaded once and culled per instance on the GPU against
 * every view that draws them, the camera's and the scene shadow's (webGPU/renderer/compute/cull):
 * the cost of a large scene follows what is in view, not what it holds. Batch `draw`'s instances
 * are the records `ranges[2 * draw]` on, `ranges[2 * draw + 1]` of them. Built by
 * `buildInstanceCullSet`; replaced, never written into.
 */
export interface InstanceCullSet {
  // Identity of the set's buffers, held by its entity
  key: string;
  entityId: number;
  records: Float32Array; // count × MESH_INSTANCE_FLOATS
  // Per instance: its world-space bounding sphere, center xyz and radius
  spheres: Float32Array;
  // Per instance: its batch's draw
  draws: Uint32Array;
  ranges: Uint32Array;
}

// What an instance batch is drawn with: a glTF or procedural material (shaded, in the opaque
// walk), or a flow or icon material (unlit and blended, after the opaque batches)
export type InstanceMaterial = GLTFMaterial | FlowMaterial | IconMaterial | ProceduralMaterial;

/**
 * Instances that move themselves through a box kept about the camera (weather: snow, falling
 * leaves): space is tiled by copies of the box, and each record's translation, world units in
 * [0, box) on every axis, is its starting place in a tile; from there it falls, sways, turns and
 * goes with the wind, and is drawn in the one tile that lies about the camera (across it,
 * when it lands on a ground). A procedural material's batch only.
 */
export interface InstancePrecipitation {
  // World units: the box's edge
  box: number;
  // World units per second, each instance within ±30%
  fall: number;
  // World units: how far an instance swings from its path
  sway: number;
  // Radians per second an instance turns about its own axis
  spin: number;
  // World units per second
  wind: Vec3;
  // A ground the instances land on instead of wrapping through the box's floor: each falls from
  // the box's height above it, lies on it `linger` seconds, fading out over the end of them, and
  // starts again at a new place. Without it they wrap on every axis
  ground?: { y: number; linger: number };
}

// Many copies of one glTF primitive with one material: one instanced draw
export interface InstanceBatch {
  // Instance-buffer cache identity, unique within the frame
  batchKey: string;
  // The entity whose removal releases what batchKey keys
  entityId: number;
  // Owner of the shared geometry and material (dataKey), as RenderData.assetId
  assetId?: string;
  geometryId: string;
  geometryData: GeometryData;
  materialKey: string;
  material: InstanceMaterial;
  atlas?: InstanceAtlas;
  // A vertex animation texture (the shader's layout: materials/GltfInstanced.wgsl) whose bones
  // the vertices follow, by JOINTS_0 / WEIGHTS_0: a glTF material's batch only
  vat?: string;
  // Drawn see-through, its colour turned toward rgb, at opacity a: a thing not built yet
  ghost?: [number, number, number, number];
  // How fast, in V units per second, the surface carries what lies on it: a flow material's
  // arrows travel at it (at the material's own speed when absent)
  carrySpeed?: number;
  // Whether the surface is multiplied by each instance's own colour (MESH_INSTANCE params.y): a
  // glTF material's batch without a vertex animation only
  tinted?: boolean;
  // Emission from the material's emissive map: a glTF material's batch only
  emission?: InstanceEmission;
  // Lit by these in place of the scene's key light and environment: a glTF material's batch only
  surroundings?: InstanceSurroundings;
  // Lit by it in place of the scene's environment: a glTF material's batch without surroundings
  irradiance?: InstanceIrradiance;
  // World-space box around every instance: a batch with one is skipped while it lies outside
  // the camera's view; one without is always drawn
  bounds?: { min: Vec3; max: Vec3 };
  // What of this batch dithers out so it never hides what the view frames: its surfaces nearer
  // the camera than its target, in a circle about the target this fraction of the view's half
  // height across (one size on screen at every depth and zoom). A glTF material's batch only
  cameraClearance?: number;
  precipitation?: InstancePrecipitation;
  records: InstanceRecords;
}

export interface EnvironmentData {
  // ambient light
  ambientColor: Vec3;
  ambientIntensity: number;

  // IBL (Image-Based Lighting)
  skyboxTexture?: string;
  irradianceTexture?: string; // diffuse environment map
  prefilterTexture?: string; // specular environment map
  brdfLUT?: string; // BRDF lookup table

  // fog
  fogColor?: Vec3;
  fogDensity?: number;
  fogNear?: number;
  fogFar?: number;
}

// separated context design
export interface SceneData {
  // scene level data
  camera: CameraData; // extracted camera data, not Entity
  lights: LightData[]; // extracted light data
  environment: EnvironmentData; // environment light, skybox, etc.
  // How the colour of everything drawn before the transparents, characters excepted, is
  // adjusted (the effects' VFXSceneDark, VfxSceneDark)
  colorAdjustment: SceneColorAdjustment;
  // The screen-space effects the tone mapping applies to the whole picture (the effects'
  // VFXPP components)
  screenEffects: SceneScreenEffects;
  // What is laid over the finished picture; absent, nothing
  cover?: ScreenCover;
}

/** A fade over the finished picture, and the bars that cut it to an aspect, over the fade. */
export interface ScreenCover {
  // The share of `color` in the picture, 0..1
  fade: number;
  // Display-referred: what the screen shows at a fade of 1
  color: Vec3;
  // Width / height of the picture between black bars; absent, the whole screen
  aspect?: number;
}

export interface SceneColorAdjustment {
  // Scales each component; [1, 1, 1] leaves it
  scale: Vec3;
  // Lerps the colour from its luminance before the scale; 1 leaves it
  saturation: number;
}

/**
 * Each pixel averages samples along the line from it toward `center`, each `intensity` of its
 * reach further: the reach is the offset to the centre times its length to the `power`, or the
 * unit direction when `averageSteps`. `center` is a world point, null the middle of the screen.
 * Intensity 0 is off.
 */
export interface SceneRadialBlur {
  intensity: number;
  power: number;
  averageSteps: boolean;
  center: Vec3 | null;
}

/** Splits red, green and blue along the same radial line, `intensity` apart (SceneRadialBlur). */
export interface SceneChromaticAberration {
  intensity: number;
  averageSteps: boolean;
  center: Vec3 | null;
}

/**
 * Darkens toward `color` away from the middle of the screen: `intensity` how far in it reaches,
 * `smoothness` how gradual its edge, `rounded` a circle instead of the screen's shape.
 */
export interface SceneVignette {
  intensity: number;
  color: Vec3;
  smoothness: number;
  rounded: boolean;
}

export interface SceneScreenEffects {
  radialBlur: SceneRadialBlur;
  chromaticAberration: SceneChromaticAberration;
  vignette: SceneVignette;
}

export function noScreenEffects(): SceneScreenEffects {
  return {
    radialBlur: { intensity: 0, power: 1, averageSteps: false, center: null },
    chromaticAberration: { intensity: 0, averageSteps: false, center: null },
    vignette: { intensity: 0, color: [0, 0, 0], smoothness: 0, rounded: false },
  };
}

export interface RenderConfig {
  // render config
  viewport: ViewportData;
  renderMode: 'AUTO' | '2D' | '3D' | 'MIXED';
  enableFrustumCulling: boolean;
  enableOcclusion: boolean;
  maxDrawCalls: number;
}

/**
 * One character's bone cloth for this frame: the rig, where its particles and colliders are
 * animated to, and how the character itself moved. The renderer steps the simulation and writes
 * the result over the cloth joints' entries of the character's joint palettes, after the CPU
 * palettes are uploaded and before any pass draws with them.
 */
export interface ClothJob {
  // The character entity's numeric id: its removal releases the simulation state
  entityId: number;
  // The model asset, owner of the rig's static GPU data
  assetId: string;
  // Static: its identity keys the rig's GPU copy
  rig: ClothRig;
  // Per particle (rig order), its animated model-space matrix this frame: 16 floats each
  anim: Float32Array;
  // Per collider (rig order), in model space this frame: a.xyz, radius at a, b.xyz, radius at b
  // (a plane: its point, 0, its normal, 0). 8 floats each
  colliders: Float32Array;
  // The same, last frame (this frame's on a reset): each substep sweeps the colliders from
  // there, as it sweeps the anchors, so a fast limb moves through the cloth in steps it can push
  previousColliders: Float32Array;
  // The model-space change taking where a world-fixed point was last frame to where it is now
  inertiaRotation: Float32Array; // quaternion xyzw
  inertiaTranslation: Float32Array;
  // World -> model rotation, quaternion xyzw
  worldToModel: Float32Array;
  // The scene's wind: its world velocity (m/s) in xyz, the simulation time its gusts run on in w
  wind: Float32Array;
  dt: number;
  // Damping ratio of the chains' pull back to the animated shape, acting on the particles'
  // deviation from the animated motion: 1 follows the body's own motion without swinging, below
  // 1 the cloth lags behind it and swings back past it
  swingDamping: number;
  // Per particle, how freely it moves, 0..1: below 1 it restores toward its animated pose that
  // much harder (wholly at 0), still colliding
  weights: Float32Array;
  // Restart from the animated pose (first frame, teleport)
  reset: boolean;
  palettes: ClothPalette[];
}

/** The cloth joints of one skin of the model: the palette (RenderData.skinKey) they patch. */
export interface ClothPalette {
  skinIndex: number;
  skinKey: string;
  // The skin's palette as the skeleton posed it (RenderData.boneMatrices of its draws)
  matrices: Float32Array;
  // Pairs (particle, joint): the joint's palette entry is the particle's matrix × its inverse bind
  entries: Uint32Array;
  inverseBinds: Float32Array; // 16 floats per pair
}

// new renderContext interface
export interface FrameData {
  scene: SceneData;
  renderables: RenderData[];
  particles: ParticleBatch[];
  instances: InstanceBatch[];
  // Bone cloth to step on the GPU before anything draws (webGPU/renderer/compute/cloth)
  cloth: ClothJob[];
  // Factory simulations ticked on the GPU (webGPU/renderer/compute/factory)
  factories: FactoryJob[];
  // The field simulations the GPU steps this frame
  fields: FieldJob[];
  // What of those simulations is drawn as a medium in the scene
  media: FieldMedium[];
  config: RenderConfig;
  globalUniforms: GlobalUniforms;
}
