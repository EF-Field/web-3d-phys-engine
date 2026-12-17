// The engine's particle-effect format (`<hgrp root>/_vfx/<effect>.vfx.json`), cooked offline
// from the Unity effect prefabs by hgrp-cook vfx. Nothing Unity-shaped survives the
// cook: transforms are in the engine's right-handed frame, curves and gradients are sampled,
// references are indices or file names.
//
// Frame conversion (the one hgrp-cook attachments applies to Unity transforms): a
// position or direction (x, y, z) becomes (-x, y, z); a quaternion (x, y, z, w) becomes
// (x, -y, -z, w); a rotation angle about x is kept and about y or z is negated.
// Units: metres, radians, seconds.

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];
export type RGBA = [number, number, number, number];

// Samples are evenly spaced over the curve's normalized time [0, 1], first and last included.
export const VFX_CURVE_SAMPLES = 64;

// Unity MinMaxCurve. `scale` multiplies the sampled values (Unity's curve multiplier).
// Random modes pick one lerp factor per particle (or per emission for emitter-level curves).
export type VfxCurve =
  | { kind: 'const'; value: number }
  | { kind: 'randomConst'; min: number; max: number }
  | { kind: 'curve'; samples: number[]; scale: number }
  | { kind: 'randomCurve'; min: number[]; max: number[]; scale: number };

// Unity MinMaxGradient, linear RGB, straight alpha (unless `applyActiveColorSpace === false`).
// Gradient samples are RGBA interleaved (VFX_CURVE_SAMPLES × 4).
export type VfxGradient =
  | { kind: 'color'; color: RGBA; applyActiveColorSpace?: boolean; mode?: 'blend' | 'fixed' }
  | {
      kind: 'randomColor';
      min: RGBA;
      max: RGBA;
      applyActiveColorSpace?: boolean;
      mode?: 'blend' | 'fixed';
    }
  | { kind: 'gradient'; samples: number[]; applyActiveColorSpace?: boolean; mode?: 'blend' | 'fixed' }
  | {
      kind: 'randomGradient';
      min: number[];
      max: number[];
      applyActiveColorSpace?: boolean;
      mode?: 'blend' | 'fixed';
    }
  // Unity's "Random Color": one random sample of the gradient per particle
  | {
      kind: 'randomFromGradient';
      samples: number[];
      applyActiveColorSpace?: boolean;
      mode?: 'blend' | 'fixed';
    };

export type VfxCurve3 =
  | { separate: false; x: VfxCurve }
  | { separate: true; x: VfxCurve; y: VfxCurve; z: VfxCurve };

export interface VfxNode {
  name: string;
  // Index into VfxEffect.nodes, -1 for the effect root. The root is the spawn point: its
  // position and rotation are identity, the mount supplies them
  parent: number;
  position: Vec3;
  rotation: Quat;
  scale: Vec3;
  active: boolean;
}

export interface VfxBurst {
  time: number;
  count: VfxCurve;
  cycles: number; // 0 = infinite
  interval: number;
  probability: number;
}

export type VfxShapeType =
  | 'sphere'
  | 'hemisphere'
  | 'cone'
  | 'coneVolume'
  | 'box'
  | 'boxShell'
  | 'boxEdge'
  | 'circle'
  | 'edge'
  | 'donut'
  | 'rectangle'
  | 'mesh';

export interface VfxShape {
  type: VfxShapeType;
  radius: number;
  radiusThickness: number; // 0 = surface, 1 = volume
  angle: number; // cone half angle
  arc: number;
  arcMode: 'random' | 'loop' | 'pingPong' | 'burstSpread';
  // A non-random arc / radius mode walks the emission point around the arc / along the radius
  // at Unity's own speed value (the Shape module's Speed field, unconverted); spread snaps it to
  // multiples of that fraction (0 = continuous)
  arcSpeed?: VfxCurve;
  arcSpread?: number;
  radiusMode?: 'loop' | 'pingPong' | 'burstSpread';
  radiusSpeed?: VfxCurve;
  radiusSpread?: number;
  length: number; // coneVolume length
  donutRadius: number;
  boxThickness: Vec3;
  position: Vec3;
  rotation: Quat;
  scale: Vec3;
  alignToDirection: boolean;
  randomDirection: number; // randomizeDirectionAmount
  sphericalDirection: number;
  randomPosition: number;
  mesh?: string; // `meshes/<name>.glb`, relative to the _vfx root
  meshEmitFrom: 'vertex' | 'edge' | 'triangle';
  useMeshColors?: boolean;
  texture?: string; // `textures/<name>.png` for ShapeModule texture emission
  textureAlphaAffectsParticles?: boolean;
  textureColorAffectsParticles?: boolean;
  textureBilinearFiltering?: boolean;
  textureChannel?: number;
  textureClipChannel?: number;
  textureClipThreshold?: number;
  textureUVChannel?: number;
}

export type VfxRenderMode = 'billboard' | 'stretched' | 'horizontal' | 'vertical' | 'mesh' | 'none';

// What the renderer packs into the shader's per-vertex streams (ParticleSystemRenderer
// m_VertexStreams, in order). The material shader reads TEXCOORDn by this list.
export type VfxVertexStream =
  | 'position'
  | 'normal'
  | 'color'
  | 'uv'
  | 'uv2'
  | 'animBlend'
  | 'animFrame'
  | 'center'
  | 'size'
  | 'rotation'
  | 'velocity'
  | 'ageLifetime' // agePercent
  | 'random'
  | 'custom1'
  | 'custom2'
  | 'tangent'
  | string; // anything else the cook could name but the engine does not feed (reported)

export interface VfxRenderer {
  mode: VfxRenderMode;
  // false: the renderer is disabled (Renderer.enabled) until a clip enables it (VfxNodeTrack.
  // enabled); its system simulates either way
  enabled?: boolean;
  material: string | null; // key into the effect's preset materials
  trailMaterial: string | null;
  mesh?: string; // `meshes/<name>.glb` for mode 'mesh'
  // Every mesh when there are several: Unity picks one per particle, by weight; `mesh` is the
  // first
  meshes?: { mesh: string; weight: number }[];
  // mode 'mesh': the materials of the mesh's submeshes after the first (`material` draws
  // submesh 0); null where the material is not in the preset
  submeshMaterials?: (string | null)[];
  alignment: 'view' | 'world' | 'local' | 'facing' | 'velocity';
  // Unity's OldestInFront / YoungestInFront; its Depth mode arrives as 'distance'
  sortMode: 'none' | 'distance' | 'oldestFirst' | 'youngestFirst';
  sortingLayer?: number;
  sortingOrder: number;
  sortingFudge: number;
  rendererPriority?: number;
  pivot: Vec3;
  flip: Vec3;
  lengthScale: number; // stretched
  velocityScale: number; // stretched
  cameraVelocityScale: number;
  minParticleSize: number; // fraction of viewport
  maxParticleSize: number;
  allowRoll?: boolean;
  vertexStreams: VfxVertexStream[];
}

export interface VfxTextureSheet {
  tilesX: number;
  tilesY: number;
  mode: 'wholeSheet' | 'singleRow';
  rowMode: 'custom' | 'random' | 'meshIndex';
  row: number;
  frameOverTime: VfxCurve; // normalized 0..1 over the sheet
  startFrame: VfxCurve; // in frames
  cycles: number;
  timeMode?: 'lifetime' | 'speed';
  speedRange?: [number, number];
}

// Unity's TrailModule. A trail's u runs from its head (0: the particle, or the youngest particle
// of a ribbon) to its tail (1); widthOverTrail and colorOverTrail are curves over that u,
// colorOverLifetime is over the particle's normalized age.
export interface VfxTrails {
  // particles: each particle draws the path it travelled; ribbon: one ribbon through the live
  // particles in birth order
  mode: 'particles' | 'ribbon';
  ratio: number; // fraction of particles with a trail
  lifetime: VfxCurve; // a trail point's life, as a fraction of its particle's lifetime
  minVertexDistance: number;
  textureMode: 'stretch' | 'tile' | 'distributePerSegment' | 'repeatPerSegment';
  ribbonCount: number;
  // A local-space system's trail points stay where they were laid in the world
  worldSpace: boolean;
  dieWithParticles: boolean;
  sizeAffectsWidth: boolean;
  sizeAffectsLifetime: boolean;
  inheritParticleColor: boolean;
  colorOverLifetime: VfxGradient;
  widthOverTrail: VfxCurve;
  colorOverTrail: VfxGradient;
  splitSubEmitterRibbons: boolean;
  // A ribbon starts at the system's transform
  attachRibbonsToTransform: boolean;
}

export interface VfxParticleSystem {
  node: number; // index into VfxEffect.nodes
  duration: number;
  looping: boolean;
  prewarm: boolean;
  // Plays when a clip switches its node on (Unity's playOnAwake on OnEnable); the effect's spawn
  // plays it either way while its node is active
  playOnAwake: boolean;
  startDelay: VfxCurve;
  simulationSpeed: number;
  simulationSpace: 'local' | 'world' | 'custom';
  customSimulationSpaceNode?: number;
  scalingMode: 'hierarchy' | 'local' | 'shape';
  seed: number; // randomSeed; autoRandomSeed systems get a stable seed from the cook
  maxParticles: number;
  ringBufferMode?: 'disabled' | 'pauseUntilReplaced' | 'loopUntilReplaced';
  ringBufferLoopRange?: [number, number];

  startLifetime: VfxCurve;
  startSpeed: VfxCurve;
  startSize: VfxCurve3;
  startRotation: VfxCurve3; // not separate: the one curve is the rotation about z (billboard roll)
  startColor: VfxGradient;
  gravityModifier: VfxCurve;
  randomizeRotationDirection: number; // flipRotation

  emission: { rateOverTime: VfxCurve; rateOverDistance: VfxCurve; bursts: VfxBurst[] };
  shape?: VfxShape;
  velocityOverLifetime?: {
    linear: { x: VfxCurve; y: VfxCurve; z: VfxCurve };
    space: 'local' | 'world';
    orbital?: { x: VfxCurve; y: VfxCurve; z: VfxCurve };
    offset?: { x: VfxCurve; y: VfxCurve; z: VfxCurve };
    radial?: VfxCurve;
    speedModifier?: VfxCurve;
  };
  limitVelocityOverLifetime?: {
    separateAxes: boolean;
    speed: VfxCurve3;
    space: 'local' | 'world';
    dampen: number;
    drag: VfxCurve;
    multiplyDragBySize: boolean;
    multiplyDragByVelocity: boolean;
  };
  inheritVelocity?: { mode: 'initial' | 'current'; curve: VfxCurve };
  forceOverLifetime?: { x: VfxCurve; y: VfxCurve; z: VfxCurve; space: 'local' | 'world' };
  noise?: {
    separateAxes: boolean;
    strength: VfxCurve3;
    frequency: number;
    scrollSpeed: VfxCurve;
    damping: boolean;
    octaves: number;
    octaveMultiplier: number;
    octaveScale: number;
    quality?: 0 | 1 | 2; // 0: 1D, 1: 2D, 2: 3D
    remapEnabled?: boolean;
    remap?: VfxCurve3;
    positionAmount: VfxCurve;
    rotationAmount: VfxCurve;
    sizeAmount: VfxCurve;
  };
  colorOverLifetime?: VfxGradient;
  sizeOverLifetime?: VfxCurve3;
  rotationOverLifetime?: VfxCurve3;
  rotationBySpeed?: { curve: VfxCurve3; range: [number, number] };
  lifetimeByEmitterSpeed?: { curve: VfxCurve; range: [number, number] };
  colorBySpeed?: { color: VfxGradient; range: [number, number] };
  sizeBySpeed?: { curve: VfxCurve3; range: [number, number] };
  externalForces?: { multiplier: number; influenceFilter: number };
  textureSheet?: VfxTextureSheet;
  // Per-particle shader data (VFXBaseV2 reads it through the custom1 / custom2 vertex streams)
  customData?: {
    custom1?: { mode: 'vector'; components: VfxCurve[] } | { mode: 'color'; color: VfxGradient };
    custom2?: { mode: 'vector'; components: VfxCurve[] } | { mode: 'color'; color: VfxGradient };
  };
  subEmitters?: {
    system: number;
    type: 'birth' | 'death' | 'collision' | 'trigger' | 'manual';
    inherit: string[];
    probability: number;
  }[];
  trails?: VfxTrails;
  renderer: VfxRenderer;
}

// A MeshRenderer / SkinnedMeshRenderer inside the effect prefab. The effect's Animator clips
// move and switch its node and drive its material properties (VfxEffect.animations).
export interface VfxSkin {
  bones: number[];
  bindPoses: number[];
}

export interface VfxMeshRenderer {
  node: number;
  mesh: string; // `meshes/<name>.glb`
  materials: (string | null)[];
  // A SkinnedMeshRenderer: its vertices are placed by its bones (node indices; the mesh's
  // JOINTS_0 index this list) x their bind poses (column-major 4x4 each, engine frame), in the
  // effect root's space — not by its node
  skin?: VfxSkin;
  // false: disabled (Renderer.enabled) until a clip enables it (VfxNodeTrack.enabled)
  enabled?: boolean;
  // Unity sortingOrder (VFXSortingOrder override or MeshRenderer.m_SortingOrder); omitted when 0
  sortingOrder?: number;
}

/**
 * A trail a node draws behind it as it moves: a ribbon through the world positions the node
 * passed, sampled on the effect's clock from `delay` seconds after the node was switched on
 * for `duration` seconds. A position stays for `timeLength` seconds times `timeLengthOverLife`
 * (evaluated at the time since `delay` over `duration`; past `duration` it is 0, so the trail
 * runs out), and only while the trail behind it is at most `maxDistance` long. Across the
 * trail, from its oldest position (0) to its newest (1, the head), `width` gives the full width
 * and `color` the vertex colour — the gradient's stored values, unconverted: the material reads
 * a trail's vertex colour as it is. `textureMode` 'stretch' runs u from 0 at the oldest position
 * to 1 at the head, evenly per position or, with `stretchUVByDistance`, by distance; 'tile' runs
 * u in world units from the head back (`revertTextureU`: from the first position recorded on).
 * Without `blade` the ribbon turns about its own line to face the camera; with it, it spans the
 * node's `axis` (node frame) at each position, the position `anchor` of the way across (0.5:
 * centred). `smoothTail`: the oldest position slides toward the next as it expires, rather
 * than disappearing at once.
 */
export interface VfxTrailStaticPoints {
  useWorldSpace: boolean;
  centerOffset: Vec3;
  points: Vec3[];
  isErosionLine: boolean;
}

export interface VfxTrailRenderer {
  node: number; // index into VfxEffect.nodes
  material: string | null;
  // false: the component or its renderer is disabled
  enabled?: boolean;
  delay: number;
  duration: number;
  timeLength: number;
  timeLengthOverLife: VfxCurve;
  maxDistance: number;
  width: VfxCurve;
  color: VfxGradient;
  textureMode: 'stretch' | 'tile';
  stretchUVByDistance: boolean;
  revertTextureU: boolean;
  blade?: { axis: [number, number, number]; anchor: number };
  smoothTail: boolean;
  sortingOrder: number;
  // Cubic Bezier trail smoothing
  smoothBezierRange?: number;
  smoothIntervalLevel?: number; // 0:0.1, 1:1.0, 2:10.0, 3:30.0
  smoothIntervalMaxCount?: number;
  lineMode?: boolean;
  recordFirstFramePosition?: boolean;
  useUV2?: boolean;
  textureMode2?: 'stretch' | 'tile';
  revertTextureU2?: boolean;
  // VFXTrailPointsTool static polyline points
  staticPoints?: VfxTrailStaticPoints;
}

export interface VfxBillboard {
  node: number;
  mode: 'billboard' | 'vertical' | 'lockUpAxis' | 'parentUpAxis';
  // Euler offset in degrees (engine frame)
  rotation: Vec3;
  enabled?: boolean;
}

export interface VfxFollowBone {
  node: number;
  targetNode: number;
  targetPath?: string;
  followRotation: boolean;
}

export interface VfxBackFaceHide {
  node: number;
  fadeRange: number;
}

export interface VfxSequenceFrame {
  node: number;
  rowCount: number;
  colCount: number;
  autoPlayBack: boolean;
  firstFrame: number;
  displayFrame: number;
  playSpeed: number;
  playFPS: number;
  extendUV: number;
  enabled?: boolean;
}

export interface VfxCharacterVolumeData {
  charMainLightControl?: boolean;
  charMainLightMode?: 0 | 1; // 0 = World / Scene, 1 = CameraFollow
  charCameraFollowMainLightBias?: [number, number];
  charEnvLightMultiplier?: number;
  charEnvShadowMultiplier?: number;
  charMainLightRangeBias?: number;
  charMainLightContrast?: number;
  charMainLightIntensity?: number;
  charMainLightSpecularIntensity?: number;
  charMainLightColor?: Vec3;
  charSkinMainLightOverrideColor?: Vec3;
  charShadowTintColor?: Vec3;
  charSkinShadowTintColor?: Vec3;
  charEyeBaseLightMultiplier?: number;
  charEyeHighlightMultiplier?: number;
  charEyeScatteringMultiplier?: number;
  charIgnoreSceneEnv?: boolean;
  charIgnoreSceneShadow?: boolean;
  charAmbientLightBaseIntensity?: number;
  charAmbientLightCustomDir?: [number, number];
  charAmbientLightDirIntensity?: number;
  charAmbientLightDirParam?: number;
  charMaxCubemap?: string;
}

export interface VfxVolumeBloomData {
  threshold?: number;
  intensity?: number;
  scatter?: number;
  tint?: Vec3;
}

export interface VfxVolumeVignetteData {
  intensity?: number;
  color?: Vec3;
  smoothness?: number;
  rounded?: boolean;
}

export interface VfxVolumeColorAdjustmentsData {
  postExposure?: number;
  contrast?: number;
  colorFilter?: Vec3;
  hueShift?: number;
  saturation?: number;
}

export interface VfxVolumeSMHData {
  shadows?: Vec3;
  midtones?: Vec3;
  highlights?: Vec3;
  shadowsStart?: number;
  shadowsEnd?: number;
  highlightsStart?: number;
  highlightsEnd?: number;
}

export interface VfxEnvironmentVolumeData {
  ambientSkyColor?: Vec3;
  ambientEquatorColor?: Vec3;
  ambientGroundColor?: Vec3;
  directionalLightColor?: Vec3;
  directionalLightIntensity?: number;
  fogColor?: Vec3;
  fogDensity?: number;
  fogNear?: number;
  fogFar?: number;
}

export interface VfxVolume {
  kind: 'urpVolume' | 'hgEnvironmentVolume';
  node: number;
  enabled: boolean;
  priority: number;
  weight: number;
  blendFactor?: number;
  characterVolume?: VfxCharacterVolumeData;
  bloom?: VfxVolumeBloomData;
  vignette?: VfxVolumeVignetteData;
  colorAdjustments?: VfxVolumeColorAdjustmentsData;
  shadowsMidtonesHighlights?: VfxVolumeSMHData;
  tonemapping?: { mode?: number };
  environment?: VfxEnvironmentVolumeData;
}

export interface VfxQuadScreenFit {
  node: number;
  enabled?: boolean;
  scaleFitMode: number;
  uniformReference: number;
  uniformScaleMultiplier: number;
  keepInFrontOfCamera: boolean;
  screenViewportPos: [number, number];
  useFixedDistance: boolean;
  distanceToCamera: number;
  rotateToCamera: boolean;
  rotation: Vec3;
}

export interface VfxScaleByFov {
  node: number;
  enabled?: boolean;
  defaultFOV: number;
  defaultScale: Vec3;
}

export interface VfxLineRenderer {
  node: number;
  enabled?: boolean;
  material: string | null;
  positions: Vec3[];
  useWorldSpace: boolean;
  loop: boolean;
  widthMultiplier: number;
  widthCurve: VfxCurve;
  color: VfxGradient;
  textureMode: 'stretch' | 'tile' | 'distributePerSegment' | 'repeatPerSegment';
  sortingOrder: number;
  alignment?: 'view' | 'transformZ';
}

export interface VfxLodGroup {
  node: number;
  lod0Nodes: number[];
  culledNodes: number[];
}

export interface VfxPlayVfxAsset {
  node: number;
  playTime: number;
  entityVfx: string[];
}

export interface VfxForceField {
  node: number;
  enabled?: boolean;
  shape: 'sphere' | 'hemisphere' | 'cylinder' | 'box';
  startRange: number;
  endRange: number;
  directionForce: Vec3;
  gravity: number;
  gravityFocus: number;
  rotationSpeed: number;
  rotationAttraction: number;
  drag: number;
  multiplyDragByParticleSize: boolean;
  multiplyDragByParticleVelocity: boolean;
}

export interface VfxEffect {
  schemaVersion: 1;
  name: string;
  nodes: VfxNode[];
  systems: VfxParticleSystem[];
  meshRenderers: VfxMeshRenderer[];
  trailRenderers?: VfxTrailRenderer[];
  sceneDarks?: VfxSceneDark[];
  windMotors?: VfxWindMotor[];
  screenEffects?: VfxScreenEffect[];
  lights?: VfxLight[];
  billboards?: VfxBillboard[];
  followBones?: VfxFollowBone[];
  backFaceHides?: VfxBackFaceHide[];
  sequenceFrames?: VfxSequenceFrame[];
  volumes?: VfxVolume[];
  quadScreenFits?: VfxQuadScreenFit[];
  scaleByFovs?: VfxScaleByFov[];
  lineRenderers?: VfxLineRenderer[];
  forceFields?: VfxForceField[];
  lodGroups?: VfxLodGroup[];
  playVfxAssets?: VfxPlayVfxAsset[];
  // Names of entity render VFX the effect applies to its host (`_vfx/entity/<name>`)
  entityVfx: string[];
  // Effect controller (effectLogicCfg), when present. `fadeOut` is how long the effect outlives
  // its duration (EffectLogicCfg.totalFadeOutTime). `autoFade`: the effect's alpha rises over
  // `fadeIn` once it starts and falls over `fadeOut` once its duration is up, when the
  // effect also turns its particle systems' emission off
  logic?: {
    duration: number;
    loop: boolean;
    delay: number;
    fadeOut: number;
    autoFade?: { fadeIn: number; fadeOut: number };
    grounded?: boolean;
    useBodyScale?: boolean;
    distanceLodInfos?: { minDistance?: number; maxDistance?: number };
  };
  // The clips the effect plays from the end of its delay, as node tracks: one entry per
  // Animator (its default state) and per clip of an EffectAnimation (VfxAnimation.sequence)
  animations?: VfxAnimation[];
  preset: string; // material preset file, relative to the _vfx root
  // What the cook dropped (modules, component types), for the conversion report
  unsupported: string[];
}

/**
 * A VFXSceneDark: while its node is active and it is enabled, the colour of everything drawn
 * before the transparents, characters excepted, is scaled by `color + (1 - color) * dark`
 * (the component-wise minimum over every active one; from `dark` 0.99 up it
 * scales nothing). `saturation`, null when it leaves saturation alone, lerps that colour from
 * its luminance. Colours linear.
 */
export interface VfxSceneDark {
  node: number; // index into VfxEffect.nodes
  enabled: boolean;
  dark: number;
  color: [number, number, number];
  saturation: number | null;
  stopAutoExposure: boolean;
}

export interface VfxCutsceneEffectEntry {
  option: 0 | 1; // 0 = Light (Additive), 1 = Dark (Multiply)
  shapeOption: 0 | 1; // 0 = Squad, 1 = Circle
  color: [number, number, number, number];
  para1: number;
  para2: number;
  leftFadeRange: number;
  rightFadeRange: number;
  xOffset: number;
  yOffset: number;
  rotation: number;
  xScale: number;
  yScale: number;
  autoStretch: boolean;
  useDepthFade: boolean;
  depthFadePosition: number;
  nearFadeIntensity: number;
  useInvertFade: boolean;
  depthFadeRange: number;
}

/**
 * An HGWindMotor: while its node is active and it is enabled it blows the air about its node, at
 * `speed` m/s (Physics.Wind.Motor has the law). A ball reaches `radius` about the node, only
 * within `angle` degrees about the node's +z; a box runs along the node's +z for `length`,
 * reaching `halfSize` to either side across (x) and up and down (y). Sizes in the node's frame: its
 * scale applies. `ramp` is in metres for a
 * ball, a share of the length for a box.
 */
export type VfxWindMotor = {
  node: number; // index into VfxEffect.nodes
  enabled: boolean;
  speed: number;
  ramp: number;
  inward: boolean;
} & (
  | { shape: 'ball'; radius: number; angle: number }
  | { shape: 'box'; halfSize: [number, number]; length: number; bothWays: boolean }
);

/**
 * A VFXPP component: while its node is active and it is enabled, it sets that effect of the
 * whole picture (SceneScreenEffects), participating in priority resolution (highest `priority`
 * wins; ties go to the later/newest active component, or most intense when unprioritized).
 * `centerOnNode`: the radial centre is its node's origin, else the middle of the screen.
 * Colours linear.
 */
export type VfxScreenEffect =
  | {
      kind: 'radialBlur';
      node: number;
      enabled: boolean;
      priority?: number;
      intensity: number;
      power: number;
      averageSteps: boolean;
      centerOnNode: boolean;
    }
  | {
      kind: 'chromaticAberration';
      node: number;
      enabled: boolean;
      priority?: number;
      intensity: number;
      averageSteps: boolean;
      centerOnNode: boolean;
    }
  | {
      kind: 'vignette';
      node: number;
      enabled: boolean;
      priority?: number;
      intensity: number;
      color: [number, number, number];
      smoothness: number;
      rounded: boolean;
      blink?: boolean;
      useIntensityWeightedBlend?: boolean;
    }
  | {
      kind: 'bwFlash';
      node: number;
      enabled: boolean;
      priority?: number;
      bwSceneLerp: number;
      bwThreshold: number;
      colorBias: number;
      colorInverse: boolean;
      useFlashTex: boolean;
      centerPosition: [number, number];
      flashTexture?: string | null;
      flashTextureWrap?: [number, number];
      flashTexTiling: [number, number];
      flashTexOffset: [number, number];
      flashTexSpeed: [number, number];
      flashIntensity: [number, number];
      useMaskTex: boolean;
      maskTexture?: string | null;
      maskTextureWrap?: [number, number];
      maskIntensity: number;
      maskUsePolarUV: boolean;
      maskTexTiling: [number, number];
      maskTexOffset: [number, number];
      flashColor: [number, number, number];
      backGroundColor: [number, number, number];
    }
  | {
      kind: 'colorAdjustments';
      node: number;
      enabled: boolean;
      priority?: number;
      saturation: number;
      color: [number, number, number];
    }
  | {
      kind: 'characterBloom';
      node: number;
      enabled: boolean;
      priority?: number;
      characterBloomEnabled: boolean;
      threshold: number;
      intensity: number;
    }
  | {
      kind: 'screenMaterial';
      node: number;
      enabled: boolean;
      priority?: number;
      material: string;
      meshMode: 'triangle' | 'grid6x6';
      gridMask?: number[];
    }
  | {
      kind: 'characterDirectionalLight';
      node: number;
      enabled: boolean;
      priority?: number;
      lightColor: [number, number, number];
      skinLightColor: [number, number, number];
      intensity: number;
      contrast: number;
      specularIntensity: number;
      rampBias: number;
      faceSdfBias: number;
      selfShadowRealisticMode: boolean;
      ignoreSceneShadow: boolean;
      customShadowTint: boolean;
      customShadowTintColor: [number, number, number];
      customShadowSkinTintColor: [number, number, number];
      eyeBaseLight: number;
      eyeHighlight: number;
      eyeScatterLight: number;
      ignoreSceneAdditionalLights: boolean;
      ignoreSceneEnv: boolean;
    }
  | {
      kind: 'characterRimLight';
      node: number;
      enabled: boolean;
      priority?: number;
      rimLightColor: [number, number, number];
      rimAngle: number;
      rimIntensity: number;
      rimWidth: number;
      rimFaceSuppression: number;
      rimAlbedo: number;
      rimMode: boolean;
      enableFaceRim: boolean;
      faceRimLightColor: [number, number, number];
      faceRimAngle: number;
      faceRimIntensity: number;
    }
  | {
      kind: 'cutsceneEffect';
      node: number;
      enabled: boolean;
      priority?: number;
      enableCompatibilityMode?: boolean;
      totalXOffset: number;
      totalYOffset: number;
      lightIntensity: number;
      darkIntensity: number;
      effectList: VfxCutsceneEffectEntry[];
    }
  | {
      kind: 'bloom';
      node: number;
      enabled: boolean;
      priority?: number;
      intensity: number;
      threshold: number;
      useAdditiveMode: boolean;
      additiveIntensity: number;
      additiveScatter: number;
      additiveThreshold: number;
      tint: [number, number, number];
    };

/** A VfxScreenEffect's fields a clip keys: 1 per frame, colours 3, enabled 1 / 0. */
export interface VfxScreenEffectKeys {
  intensity?: number[];
  power?: number[];
  smoothness?: number[];
  color?: number[];
  enabled?: number[];
  priority?: number[];
  centerOnNode?: number[];
  bwSceneLerp?: number[];
  bwThreshold?: number[];
  colorBias?: number[];
  colorInverse?: number[];
  flashIntensity?: number[];
  maskIntensity?: number[];
  maskTexOffset?: number[];
  maskTexTiling?: number[];
  flashColor?: number[];
  backGroundColor?: number[];
  saturation?: number[];
  threshold?: number[];
  additiveIntensity?: number[];
  additiveScatter?: number[];
  additiveThreshold?: number[];
  tint?: number[];
  contrast?: number[];
  specularIntensity?: number[];
  rampBias?: number[];
  faceSdfBias?: number[];
  lightColor?: number[];
  customShadowTint?: number[];
  customShadowTintColor?: number[];
  selfShadowRealisticMode?: number[];
  eyeBaseLight?: number[];
  eyeScatterLight?: number[];
  eyeHighlight?: number[];
  rimAngle?: number[];
  rimIntensity?: number[];
  rimWidth?: number[];
  rimFaceSuppression?: number[];
  rimAlbedo?: number[];
  rimLightColor?: number[];
  enableFaceRim?: number[];
  faceRimAngle?: number[];
  faceRimIntensity?: number[];
  totalXOffset?: number[];
  totalYOffset?: number[];
  lightIntensity?: number[];
  darkIntensity?: number[];
}

/**
 * A point or spot light of the effect, lighting the characters while its node is active and it
 * is enabled. It sits at its node's origin; a spot shines along the node's +z with full apex
 * angles `innerSpotAngle` (full strength) and `spotAngle` (none), degrees. `range` is in the
 * effect's authored metres, unscaled by its nodes. Colour linear, before `intensity`. `npr` is
 * what the HGRP character shading reads of it: the light formula (`type`), that formula's
 * parameter row and the distance falloff exponent (HGRPLightComponent).
 */
export interface VfxLight {
  node: number; // index into VfxEffect.nodes
  enabled: boolean;
  type: 'point' | 'spot';
  color: [number, number, number];
  intensity: number;
  range: number;
  spotAngle: number;
  innerSpotAngle: number;
  specularIntensity: number;
  npr: { type: number; params: [number, number, number, number]; falloffExponent: number };
}

/**
 * One Animator clip over an effect's nodes, sampled: frame `i` is the clip at `i / rate`
 * seconds, `frames` frames in all. The clip runs on the effect's time from its spawn at `speed`
 * (the state's); one that does not `loop` holds its last frame. A track keys only the channels
 * the clip animates, in the frame of VfxNode (position, rotation as a quaternion, scale);
 * `active` is the node's GameObject activity (1 / 0) per frame, `enabled` its renderer's
 * Renderer.enabled, which hides that renderer alone. `material` holds the material properties
 * the clip drives on the node's renderer, by HLSL name: Unity writes them through the
 * renderer's property block, over every material of the renderer.
 */
export interface VfxAnimation {
  clip: string;
  rate: number;
  frames: number;
  loop: boolean;
  speed: number;
  tracks: VfxNodeTrack[];
  sequence?: VfxClipSequence;
}

/**
 * A clip's place in a sequence of clips one component plays (an EffectAnimation): the clips
 * that share `id` take turns on its nodes. `start` plays once from the end of the effect's
 * delay; `loop` takes over when `start` is done (from the delay when there is no `start`) and
 * loops; `end` takes over when the effect stops — its spawner stops it, or the duration of an
 * effect that does not loop is up — and holds its last frame. Only the latest clip of a
 * sequence to have taken over writes its channels; a sequence clip that keys nothing drawn is
 * kept (tracks empty), since it times the others.
 */
export interface VfxClipSequence {
  id: number;
  phase: 'start' | 'loop' | 'end';
}

export interface VfxNodeTrack {
  node: number; // index into VfxEffect.nodes
  position?: number[]; // 3 per frame
  rotation?: number[]; // 4 per frame
  scale?: number[]; // 3 per frame
  active?: number[]; // 1 per frame
  // The node's renderer (mesh or particle system renderer) enabled, 1 / 0 per frame
  enabled?: number[];
  material?: {
    floats?: Record<string, number[]>; // 1 per frame
    vectors?: Record<string, number[]>; // 4 per frame
  };
  // The node's particle system emission rates the clip keys: a MinMaxCurve's scalar (the
  // constant, the random range's top, or the curve's multiplier) and its minScalar (the random
  // range's bottom), 1 per frame
  emission?: {
    rateOverTime?: number[];
    rateOverTimeMin?: number[];
    rateOverDistance?: number[];
    rateOverDistanceMin?: number[];
  };
  // The node's VFXTrailRenderer fields the clip keys, 1 per frame
  trail?: {
    widthScale?: number[];
    maxDistance?: number[];
  };
  // The node's light fields the clip keys (VfxLight): colour 3 per frame, the NPR row 4, the
  // rest 1
  light?: {
    intensity?: number[];
    color?: number[];
    range?: number[];
    spotAngle?: number[];
    innerSpotAngle?: number[];
    params?: number[];
    falloffExponent?: number[];
  };
  // The node's VFXSceneDark fields the clip keys
  sceneDark?: {
    dark?: number[]; // 1 per frame
    color?: number[]; // 3 per frame
    saturation?: number[]; // 1 per frame
    enabled?: number[]; // 1 / 0 per frame
  };
  // The node's HGWindMotor fields the clip keys
  wind?: {
    speed?: number[]; // 1 per frame, as the two below
    ramp?: number[];
    radius?: number[];
    inward?: number[]; // 1 / 0 per frame
    enabled?: number[]; // 1 / 0 per frame
  };
  // The node's VFXPP components' fields the clip keys, by kind
  screenEffects?: Partial<Record<VfxScreenEffect['kind'], VfxScreenEffectKeys>>;
  // The node's VFXSequenceFrame keyed channels (1 per frame)
  sequenceFrame?: { displayFrame?: number[]; firstFrame?: number[]; enabled?: number[] };
  // The node's VFXBillBoard keyed channels (rotation 3 per frame in degrees, enabled 1 / 0)
  billboard?: { rotation?: number[]; enabled?: number[] };
  // The node's URP Volume / HGEnvironmentVolume keyed channels (1 per frame)
  volume?: { enabled?: number[]; blendFactor?: number[]; weight?: number[] };
  // The node's LineRenderer keyed channels
  line?: { widthMultiplier?: number[]; enabled?: number[] };
  // Additional ParticleSystem clip channels (burst count, shape, startColor.a, force/limit/rotOL)
  particleSystem?: {
    burstCount?: Record<string, number[]>;
    shapeRadius?: number[];
    shapeScale?: number[];
    startColorAlpha?: number[];
    rotationOverLifetime?: number[];
    limitSpeed?: number[];
    forceOverLifetime?: number[];
  };
}

// A character's effect triggers (`<actor>/vfx.json`), cooked from the export's Animator state
// machines (the AnimatorBehaviourPlayEffect behaviours on their states).
// Entering an Animator state spawns its effects; the viewer plays clips, so they are keyed by
// the character's clip names. A grafted prop's own Animator plays its clips alongside the
// character's and its states mirror the character's, so its effects are listed under the
// character clip and state it plays with. Several states can share a clip with different
// effects (`byClip[clip].length > 1`).
export interface VfxTrigger {
  effect: string;
  // The Unity transform it hangs under, as authored; null = the firing Animator's own object
  mountPoint: string | null;
  // The grafted prop (attachments.json mount name) whose Animator fires it; null = the
  // character's
  animator: string | null;
  // The glb node carrying it: its name path below the scene root, '' for the scene root
  node: string;
  // Column-major transform from that node to the effect root: the inverse of the node's FBX ->
  // glb frame change, since the effect is authored in its mount's FBX frame
  socket: number[];
  finishWhenExit: boolean;
  finishWhenTransition: boolean;
  stationary: boolean; // isStationaryPosition: spawn at the mount, then stay in world space
  // A carried root takes the mount's rotation / lossy scale only where these are set, else the
  // character's axes (shouldFollowMainObjRotation's rotation, and the Unity world's under the
  // convention that it is the character's model space) and unit scale
  followRotation: boolean;
  followScale: boolean;
  // The firing Animator object's local scale, a stationary effect's scale
  animatorScale: [number, number, number];
  screenFx: boolean;
}

export interface HGRPVfxTriggers {
  schemaVersion: 2;
  character: string;
  byClip: Record<string, { state: string; effects: VfxTrigger[] }[]>;
  // Absent from a vfx.json cooked before the display config was
  displayConfig?: HGRPVfxDisplayConfig;
  // EntityVFXRendererType of the character's own renderers by node path below the model root;
  // an unlisted renderer is Normal
  rendererTypes?: Record<string, number>;
}

// An effect the display config places outside the Animator, on a glb node as a trigger is
export interface VfxDisplayEffect {
  effect: string;
  mountPoint: string | null;
  animator: string | null;
  node: string;
  socket: number[];
  followRotation: boolean;
  followScale: boolean;
  // In the mount's frame, applied before the follow flags (a Unity TransformPoint)
  offset: [number, number, number];
}

// The character display config's effects (the asset set's CharacterDisplayData): weapon change
// and max-potential particle effects, and the weapon's appear / disappear entity render VFX
// (names only; a dissolve on the weapon's renderers, not a particle effect)
export interface HGRPVfxDisplayConfig {
  weaponChange: VfxDisplayEffect[];
  potential: VfxDisplayEffect[];
  weaponAppear: { effects: string[]; duration: number };
  weaponDisappear: { effects: string[]; duration: number };
}
