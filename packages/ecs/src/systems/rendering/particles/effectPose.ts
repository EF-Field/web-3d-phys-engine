import type {
  VfxAnimation,
  VfxEffect,
  VfxLight,
  VfxNodeTrack,
  VfxSceneDark,
  VfxScreenEffect,
  VfxVolume,
  VfxWindMotor,
} from '@renderer/assets/vfx/types';
import type { RenderMaterialOverride } from '@renderer/frame/types';
import { mat4, quat, vec3 } from 'gl-matrix';

type Vec4 = [number, number, number, number];

interface MaterialWrites extends RenderMaterialOverride {
  floats: Record<string, number>;
  vectors: Record<string, Vec4>;
}

const EMISSION_FIELDS = [
  'rateOverTime',
  'rateOverTimeMin',
  'rateOverDistance',
  'rateOverDistanceMin',
] as const;
const TRAIL_FIELDS = ['widthScale', 'maxDistance'] as const;

const SCREEN_EFFECT_SCALARS = [
  'priority',
  'intensity',
  'power',
  'smoothness',
  'bwSceneLerp',
  'bwThreshold',
  'colorBias',
  'maskIntensity',
  'saturation',
  'threshold',
  'additiveIntensity',
  'additiveScatter',
  'additiveThreshold',
  'contrast',
  'specularIntensity',
  'rampBias',
  'faceSdfBias',
  'eyeBaseLight',
  'eyeHighlight',
  'eyeScatterLight',
  'rimAngle',
  'rimIntensity',
  'rimWidth',
  'rimFaceSuppression',
  'rimAlbedo',
  'faceRimAngle',
  'faceRimIntensity',
  'totalXOffset',
  'totalYOffset',
  'lightIntensity',
  'darkIntensity',
] as const;

const SCREEN_EFFECT_VEC3S = [
  'color',
  'tint',
  'flashColor',
  'backGroundColor',
  'lightColor',
  'customShadowTintColor',
  'rimLightColor',
] as const;

const SCREEN_EFFECT_VEC2S = ['flashIntensity', 'maskTexOffset', 'maskTexTiling'] as const;

const SCREEN_EFFECT_BOOLS = [
  'centerOnNode',
  'colorInverse',
  'customShadowTint',
  'selfShadowRealisticMode',
  'enableFaceRim',
] as const;

interface NodeTrack {
  animation: VfxAnimation;
  // Index into VfxEffect.animations
  slot: number;
  track: VfxNodeTrack;
}

// The animations of one clip sequence (VfxClipSequence), by index
interface Sequence {
  start?: number;
  loop?: number;
  end?: number;
}

/**
 * A particle system's emission rate scalars at one time (VfxNodeTrack.emission); NaN where no
 * clip keys them.
 */
export interface EmissionKeys {
  rateOverTime: number;
  rateOverTimeMin: number;
  rateOverDistance: number;
  rateOverDistanceMin: number;
}

/** A VFXTrailRenderer's keyed fields at one time (VfxNodeTrack.trail); NaN where unkeyed. */
export interface TrailKeys {
  widthScale: number;
  maxDistance: number;
}

/** A LineRenderer's keyed fields at one time (VfxNodeTrack.line); NaN where unkeyed. */
export interface LineKeys {
  widthMultiplier: number;
  enabled: number;
}

/** An HGWindMotor's fields at one time. */
export interface WindMotorState {
  windSpeed: number;
  radius: number;
  rangeIn: number;
  focus: number;
}

/**
 * Additional ParticleSystem clip channels (VfxNodeTrack.particleSystem); NaN where unkeyed.
 */
export interface ParticleSystemKeys {
  burstCount: Map<number, number>;
  shapeRadius: number;
  shapeScale: [number, number, number];
  startColorAlpha: number;
  rotationOverLifetime: [number, number, number];
  limitSpeed: [number, number, number];
  forceOverLifetime: [number, number, number];
}

export function createParticleSystemKeys(): ParticleSystemKeys {
  return {
    burstCount: new Map(),
    shapeRadius: Number.NaN,
    shapeScale: [Number.NaN, Number.NaN, Number.NaN],
    startColorAlpha: Number.NaN,
    rotationOverLifetime: [Number.NaN, Number.NaN, Number.NaN],
    limitSpeed: [Number.NaN, Number.NaN, Number.NaN],
    forceOverLifetime: [Number.NaN, Number.NaN, Number.NaN],
  };
}

export function restWindMotor(motor: VfxWindMotor, out: WindMotorState): void {
  out.windSpeed = motor.windSpeed;
  out.radius = motor.radius;
  out.rangeIn = motor.rangeIn;
  out.focus = motor.focus;
}

/** A VFXSceneDark's fields at one time (VfxSceneDark). */
export interface SceneDarkState {
  dark: number;
  color: vec3;
  saturation: number | null;
}

/** A VFXPP component's fields at one time (VfxScreenEffect; what its kind does not have stays). */
export interface ScreenEffectState {
  priority: number;
  intensity: number;
  power: number;
  smoothness: number;
  color: vec3;
  centerOnNode: boolean;
  bwSceneLerp: number;
  bwThreshold: number;
  colorBias: number;
  colorInverse: boolean;
  flashIntensity: [number, number];
  maskIntensity: number;
  maskTexOffset: [number, number];
  maskTexTiling: [number, number];
  flashColor: vec3;
  backGroundColor: vec3;
  saturation: number;
  threshold: number;
  additiveIntensity: number;
  additiveScatter: number;
  additiveThreshold: number;
  tint: vec3;
  contrast: number;
  specularIntensity: number;
  rampBias: number;
  faceSdfBias: number;
  eyeBaseLight: number;
  eyeHighlight: number;
  eyeScatterLight: number;
  lightColor: vec3;
  customShadowTint: boolean;
  customShadowTintColor: vec3;
  selfShadowRealisticMode: boolean;
  rimAngle: number;
  rimIntensity: number;
  rimWidth: number;
  rimFaceSuppression: number;
  rimAlbedo: number;
  rimLightColor: vec3;
  enableFaceRim: boolean;
  faceRimAngle: number;
  faceRimIntensity: number;
  totalXOffset: number;
  totalYOffset: number;
  lightIntensity: number;
  darkIntensity: number;
}

export function createScreenEffectState(): ScreenEffectState {
  return {
    priority: 0,
    intensity: 0,
    power: 1,
    smoothness: 0,
    color: vec3.create(),
    centerOnNode: false,
    bwSceneLerp: 1,
    bwThreshold: 0.51,
    colorBias: 0,
    colorInverse: false,
    flashIntensity: [1, 1],
    maskIntensity: 0,
    maskTexOffset: [0, 0],
    maskTexTiling: [1, 1],
    flashColor: vec3.fromValues(1, 1, 1),
    backGroundColor: vec3.create(),
    saturation: 0,
    threshold: 0.75,
    additiveIntensity: 0,
    additiveScatter: 0.5,
    additiveThreshold: 1,
    tint: vec3.fromValues(1, 1, 1),
    contrast: 0.5,
    specularIntensity: 1,
    rampBias: 0,
    faceSdfBias: 0,
    eyeBaseLight: 1,
    eyeHighlight: 1,
    eyeScatterLight: 1,
    lightColor: vec3.fromValues(1, 1, 1),
    customShadowTint: false,
    customShadowTintColor: vec3.fromValues(1, 1, 1),
    selfShadowRealisticMode: false,
    rimAngle: 0,
    rimIntensity: 1,
    rimWidth: 0.4,
    rimFaceSuppression: 0,
    rimAlbedo: 0,
    rimLightColor: vec3.fromValues(1, 1, 1),
    enableFaceRim: false,
    faceRimAngle: 0.1,
    faceRimIntensity: 1,
    totalXOffset: 0,
    totalYOffset: 0,
    lightIntensity: 1,
    darkIntensity: 1,
  };
}

/** `effect`'s authored fields into `out`. */
export function restScreenEffect(effect: VfxScreenEffect, out: ScreenEffectState): void {
  out.priority = effect.priority ?? 0;
  switch (effect.kind) {
    case 'radialBlur':
      out.intensity = effect.intensity;
      out.power = effect.power;
      out.centerOnNode = effect.centerOnNode;
      break;
    case 'chromaticAberration':
      out.intensity = effect.intensity;
      out.centerOnNode = effect.centerOnNode;
      break;
    case 'vignette':
      out.intensity = effect.intensity;
      out.smoothness = effect.smoothness;
      vec3.copy(out.color, effect.color);
      break;
    case 'bwFlash':
      out.bwSceneLerp = effect.bwSceneLerp;
      out.bwThreshold = effect.bwThreshold;
      out.colorBias = effect.colorBias;
      out.colorInverse = effect.colorInverse;
      out.flashIntensity[0] = effect.flashIntensity[0];
      out.flashIntensity[1] = effect.flashIntensity[1];
      out.maskIntensity = effect.maskIntensity;
      out.maskTexOffset[0] = effect.maskTexOffset[0];
      out.maskTexOffset[1] = effect.maskTexOffset[1];
      out.maskTexTiling[0] = effect.maskTexTiling[0];
      out.maskTexTiling[1] = effect.maskTexTiling[1];
      vec3.copy(out.flashColor, effect.flashColor);
      vec3.copy(out.backGroundColor, effect.backGroundColor);
      break;
    case 'colorAdjustments':
      out.saturation = effect.saturation;
      vec3.copy(out.color, effect.color);
      break;
    case 'characterBloom':
      out.threshold = effect.threshold;
      out.intensity = effect.intensity;
      break;
    case 'bloom':
      out.intensity = effect.intensity;
      out.threshold = effect.threshold;
      out.additiveIntensity = effect.additiveIntensity;
      out.additiveScatter = effect.additiveScatter;
      out.additiveThreshold = effect.additiveThreshold;
      vec3.copy(out.tint, effect.tint);
      break;
    case 'characterDirectionalLight':
      vec3.copy(out.lightColor, effect.lightColor);
      out.customShadowTint = effect.customShadowTint;
      vec3.copy(out.customShadowTintColor, effect.customShadowTintColor);
      out.selfShadowRealisticMode = effect.selfShadowRealisticMode;
      out.intensity = effect.intensity;
      out.contrast = effect.contrast;
      out.specularIntensity = effect.specularIntensity;
      out.rampBias = effect.rampBias;
      out.faceSdfBias = effect.faceSdfBias;
      out.eyeBaseLight = effect.eyeBaseLight;
      out.eyeHighlight = effect.eyeHighlight;
      out.eyeScatterLight = effect.eyeScatterLight;
      break;
    case 'characterRimLight':
      vec3.copy(out.rimLightColor, effect.rimLightColor);
      out.rimAngle = effect.rimAngle;
      out.rimIntensity = effect.rimIntensity;
      out.rimWidth = effect.rimWidth;
      out.rimFaceSuppression = effect.rimFaceSuppression;
      out.rimAlbedo = effect.rimAlbedo;
      out.enableFaceRim = effect.enableFaceRim;
      out.faceRimAngle = effect.faceRimAngle;
      out.faceRimIntensity = effect.faceRimIntensity;
      break;
    case 'cutsceneEffect':
      out.totalXOffset = effect.totalXOffset;
      out.totalYOffset = effect.totalYOffset;
      out.lightIntensity = effect.lightIntensity;
      out.darkIntensity = effect.darkIntensity;
      break;
    case 'screenMaterial':
      break;
  }
}

/** A light's fields at one time (VfxLight). */
export interface LightState {
  color: vec3;
  intensity: number;
  range: number;
  spotAngle: number;
  innerSpotAngle: number;
  params: [number, number, number, number];
  falloffExponent: number;
}

const LIGHT_SCALARS = [
  'intensity',
  'range',
  'spotAngle',
  'innerSpotAngle',
  'falloffExponent',
] as const;

/** `light`'s authored fields, into `out`. */
export function restLight(light: VfxLight, out: LightState): void {
  vec3.copy(out.color, light.color);
  out.intensity = light.intensity;
  out.range = light.range;
  out.spotAngle = light.spotAngle;
  out.innerSpotAngle = light.innerSpotAngle;
  out.falloffExponent = light.npr.falloffExponent;
  for (let c = 0; c < 4; c++) out.params[c] = light.npr.params[c];
}

/**
 * An effect prefab's nodes posed at an effect time: each node at its rest transform and
 * activity (VfxEffect.nodes) unless one of the effect's Animator clips (VfxEffect.animations)
 * keys it. A clip plays from the end of the effect's delay (EffectInstance keeps its Animators
 * culled and its EffectAnimation stopped until then, so the nodes rest) at its state's speed,
 * and one that does not loop holds its last frame. The clips of a sequence (VfxClipSequence)
 * take turns instead: each plays from the moment it takes over, and only the latest to have
 * taken over writes, so the pose at a time depends on the time the effect stops as well. Between sampled frames positions and scales
 * interpolate linearly, rotations spherically, and activity and renderer enabling keep the
 * earlier frame's value. Material properties (VfxNodeTrack.material), emission rates
 * (VfxNodeTrack.emission) and trail fields (VfxNodeTrack.trail) interpolate linearly.
 */
export class EffectPose {
  private readonly effect: VfxEffect;
  private readonly tracks: NodeTrack[][];
  private readonly locals: mat4[];
  private readonly localScales: Float32Array;
  private readonly localActive: Uint8Array;
  private readonly toRoot: mat4[];
  private readonly chainActive: Uint8Array;
  private readonly composed: Uint8Array;
  private readonly start: number;
  private readonly animations: VfxAnimation[];
  private readonly sequences = new Map<number, Sequence>();
  // Seconds into each animation's clip at the posed time; NaN while it does not play
  private readonly clipTimes: Float64Array;
  private time = Number.NaN;
  private stop = Number.NaN;
  // Sampled frame of the posed time: frames i and j, u of the way from i to j
  private i = 0;
  private j = 0;
  private u = 0;

  private readonly position = vec3.create();
  private readonly rotation = quat.create();
  private readonly scale = vec3.create();
  private readonly from = quat.create();
  private readonly to = quat.create();

  constructor(effect: VfxEffect) {
    this.effect = effect;
    this.start = Math.max(0, effect.logic?.delay ?? 0);
    const count = effect.nodes.length;
    this.tracks = Array.from({ length: count }, () => []);
    this.animations = effect.animations ?? [];
    this.clipTimes = new Float64Array(this.animations.length);
    this.animations.forEach((animation, slot) => {
      for (const track of animation.tracks) {
        this.tracks[track.node]?.push({ animation, slot, track });
      }
      const sequence = animation.sequence;
      if (!sequence) return;
      // Empty loop/end clips do not take over, so the Start clip holds its final frame.
      if (sequence.phase !== 'start' && animation.tracks.length === 0) return;
      const phases = this.sequences.get(sequence.id) ?? {};
      phases[sequence.phase] ??= slot;
      this.sequences.set(sequence.id, phases);
    });
    this.locals = Array.from({ length: count }, () => mat4.create());
    this.localScales = new Float32Array(count * 3);
    effect.nodes.forEach((node, index) => {
      this.localScales[index * 3] = node.scale[0];
      this.localScales[index * 3 + 1] = node.scale[1];
      this.localScales[index * 3 + 2] = node.scale[2];
    });
    this.toRoot = Array.from({ length: count }, () => mat4.create());
    this.localActive = new Uint8Array(count);
    this.chainActive = new Uint8Array(count);
    this.composed = new Uint8Array(count);
  }

  /** Whether any clip keys the effect's nodes. */
  static animates(effect: VfxEffect): boolean {
    return (effect.animations ?? []).some((animation) => animation.tracks.length > 0);
  }

  /**
   * Whether node `index` can be active at some time: every node on its chain is active at rest
   * or switched on by a clip.
   */
  canBeActive(index: number): boolean {
    for (let n = index, guard = 0; n >= 0 && guard < this.effect.nodes.length; guard++) {
      const node = this.effect.nodes[n];
      if (!node) break;
      const switched = this.tracks[n].some(({ track }) => track.active?.some((value) => value));
      if (!node.active && !switched) return false;
      n = node.parent;
    }
    return true;
  }

  /** Whether a clip drives material properties on node `index`'s renderer. */
  drivesMaterial(index: number): boolean {
    return this.tracks[index]?.some(({ track }) => track.material) ?? false;
  }

  /**
   * The material properties the clips drive on node `index`'s renderer at the posed time;
   * undefined when none do.
   */
  materialAt(index: number): RenderMaterialOverride | undefined {
    let out: MaterialWrites | undefined;
    for (const { animation, slot, track } of this.tracks[index]) {
      const material = track.material;
      const clipTime = this.clipTimes[slot];
      if (!material || Number.isNaN(clipTime)) continue;
      out ??= { keywords: [], floats: {}, vectors: {}, textures: {} };
      this.frame(animation, clipTime);
      const { i, j, u } = this;
      for (const [name, values] of Object.entries(material.floats ?? {})) {
        out.floats[name] = values[i] * (1 - u) + values[j] * u;
      }
      for (const [name, values] of Object.entries(material.vectors ?? {})) {
        const v: Vec4 = [0, 0, 0, 0];
        for (let c = 0; c < 4; c++) v[c] = values[i * 4 + c] * (1 - u) + values[j * 4 + c] * u;
        out.vectors[name] = v;
      }
    }
    return out;
  }

  /** Whether a clip keys the emission of node `index`'s particle system. */
  drivesEmission(index: number): boolean {
    return this.tracks[index]?.some(({ track }) => track.emission) ?? false;
  }

  /** The emission rate scalars the clips key on node `index` at the posed time, into `out`. */
  emissionAt(index: number, out: EmissionKeys): void {
    this.keyedAt(index, (track) => track.emission, EMISSION_FIELDS, out);
  }

  /** Whether a clip keys the trail renderer on node `index`. */
  drivesTrail(index: number): boolean {
    return this.tracks[index]?.some(({ track }) => track.trail) ?? false;
  }

  /** The trail renderer fields the clips key on node `index` at the posed time, into `out`. */
  trailAt(index: number, out: TrailKeys): void {
    this.keyedAt(index, (track) => track.trail, TRAIL_FIELDS, out);
  }

  /** Whether a clip keys the line renderer on node `index`. */
  drivesLine(index: number): boolean {
    return this.tracks[index]?.some(({ track }) => track.line || track.enabled) ?? false;
  }

  /** The line renderer fields the clips key on node `index` at the posed time, into `out`. */
  lineAt(index: number, out: LineKeys): void {
    out.widthMultiplier = Number.NaN;
    out.enabled = Number.NaN;
    for (const { animation, slot, track } of this.tracks[index] ?? []) {
      const clipTime = this.clipTimes[slot];
      if (animation.frames < 1 || Number.isNaN(clipTime)) continue;
      this.frame(animation, clipTime);
      const { i, j, u } = this;
      if (track.enabled) out.enabled = track.enabled[i] !== 0 ? 1 : 0;
      const keyed = track.line;
      if (keyed) {
        if (keyed.widthMultiplier) {
          out.widthMultiplier = keyed.widthMultiplier[i] * (1 - u) + keyed.widthMultiplier[j] * u;
        }
        if (keyed.enabled) out.enabled = keyed.enabled[i] !== 0 ? 1 : 0;
      }
    }
  }

  /**
   * Keyed `VfxWindMotor` channels at the posed time, into `out`.
   * Returns whether the wind motor is enabled and every node on its chain is active.
   */
  windMotorAt(motor: VfxWindMotor, out: WindMotorState): boolean {
    restWindMotor(motor, out);
    let enabled = motor.enabled !== false;
    for (const { animation, slot, track } of this.tracks[motor.node] ?? []) {
      const keyed = track.windMotor;
      const clipTime = this.clipTimes[slot];
      if (!keyed || animation.frames < 1 || Number.isNaN(clipTime)) continue;
      this.frame(animation, clipTime);
      const { i, j, u } = this;
      if (keyed.windSpeed) out.windSpeed = keyed.windSpeed[i] * (1 - u) + keyed.windSpeed[j] * u;
      if (keyed.radius) out.radius = keyed.radius[i] * (1 - u) + keyed.radius[j] * u;
      if (keyed.rangeIn) out.rangeIn = keyed.rangeIn[i] * (1 - u) + keyed.rangeIn[j] * u;
      if (keyed.focus) out.focus = keyed.focus[i] * (1 - u) + keyed.focus[j] * u;
      if (keyed.enabled) enabled = keyed.enabled[i] !== 0;
    }
    return this.compose(motor.node, 0) && enabled;
  }

  /** Whether a clip keys `VfxNodeTrack.particleSystem` curves on node `index`. */
  drivesParticleSystem(index: number): boolean {
    return this.tracks[index]?.some(({ track }) => track.particleSystem) ?? false;
  }

  /** Samples `VfxNodeTrack.particleSystem` channels on node `index` at the posed time, into `out`. */
  particleSystemAt(index: number, out: ParticleSystemKeys): void {
    out.burstCount.clear();
    out.shapeRadius = Number.NaN;
    out.shapeScale[0] = out.shapeScale[1] = out.shapeScale[2] = Number.NaN;
    out.startColorAlpha = Number.NaN;
    out.rotationOverLifetime[0] = out.rotationOverLifetime[1] = out.rotationOverLifetime[2] = Number.NaN;
    out.limitSpeed[0] = out.limitSpeed[1] = out.limitSpeed[2] = Number.NaN;
    out.forceOverLifetime[0] = out.forceOverLifetime[1] = out.forceOverLifetime[2] = Number.NaN;
    for (const { animation, slot, track } of this.tracks[index] ?? []) {
      const keyed = track.particleSystem;
      const clipTime = this.clipTimes[slot];
      if (!keyed || animation.frames < 1 || Number.isNaN(clipTime)) continue;
      this.frame(animation, clipTime);
      const { i, j, u } = this;
      if (keyed.burstCount) {
        for (const [key, values] of Object.entries(keyed.burstCount)) {
          const burstIndex = Number(key);
          if (Number.isInteger(burstIndex) && values.length > j) {
            out.burstCount.set(burstIndex, values[i] * (1 - u) + values[j] * u);
          }
        }
      }
      if (keyed.shapeRadius && keyed.shapeRadius.length > j) {
        out.shapeRadius = keyed.shapeRadius[i] * (1 - u) + keyed.shapeRadius[j] * u;
      }
      if (keyed.startColorAlpha && keyed.startColorAlpha.length > j) {
        out.startColorAlpha = keyed.startColorAlpha[i] * (1 - u) + keyed.startColorAlpha[j] * u;
      }
      if (keyed.shapeScale) sampleVecOrScalar(keyed.shapeScale, animation.frames, i, j, u, out.shapeScale);
      if (keyed.rotationOverLifetime) {
        sampleVecOrScalar(keyed.rotationOverLifetime, animation.frames, i, j, u, out.rotationOverLifetime);
      }
      if (keyed.limitSpeed) sampleVecOrScalar(keyed.limitSpeed, animation.frames, i, j, u, out.limitSpeed);
      if (keyed.forceOverLifetime) {
        sampleVecOrScalar(keyed.forceOverLifetime, animation.frames, i, j, u, out.forceOverLifetime);
      }
    }
  }

  // The scalar channel `fields` of node `index` at the posed time, as the clips key it (`of`
  // picks the channel group from a track), into `out`; NaN where no clip keys a field
  private keyedAt<K extends string>(
    index: number,
    of: (track: VfxNodeTrack) => Partial<Record<K, number[]>> | undefined,
    fields: readonly K[],
    out: Record<K, number>,
  ): void {
    for (const field of fields) out[field] = Number.NaN;
    for (const { animation, slot, track } of this.tracks[index] ?? []) {
      const keyed = of(track);
      const clipTime = this.clipTimes[slot];
      if (!keyed || animation.frames < 1 || Number.isNaN(clipTime)) continue;
      this.frame(animation, clipTime);
      const { i, j, u } = this;
      for (const field of fields) {
        const values = keyed[field];
        if (values) out[field] = values[i] * (1 - u) + values[j] * u;
      }
    }
  }

  /**
   * `sceneDark`'s fields at the posed time, as its node's clips key them over its authored
   * values, into `out`; whether it is enabled and every node on its chain active.
   */
  sceneDarkAt(sceneDark: VfxSceneDark, out: SceneDarkState): boolean {
    out.dark = sceneDark.dark;
    vec3.copy(out.color, sceneDark.color);
    out.saturation = sceneDark.saturation;
    let enabled = sceneDark.enabled;
    for (const { animation, slot, track } of this.tracks[sceneDark.node] ?? []) {
      const keyed = track.sceneDark;
      const clipTime = this.clipTimes[slot];
      if (!keyed || animation.frames < 1 || Number.isNaN(clipTime)) continue;
      this.frame(animation, clipTime);
      const { i, j, u } = this;
      if (keyed.dark) out.dark = keyed.dark[i] * (1 - u) + keyed.dark[j] * u;
      if (keyed.color) lerp3(out.color, keyed.color, i, j, u);
      if (keyed.saturation && out.saturation !== null) {
        out.saturation = keyed.saturation[i] * (1 - u) + keyed.saturation[j] * u;
      }
      if (keyed.enabled) enabled = keyed.enabled[i] !== 0;
    }
    return this.compose(sceneDark.node, 0) && enabled;
  }

  /**
   * `effect`'s fields at the posed time, as its node's clips key them over its authored values,
   * into `out`; whether it is enabled and every node on its chain active.
   */
  screenEffectAt(effect: VfxScreenEffect, out: ScreenEffectState): boolean {
    restScreenEffect(effect, out);
    let enabled = effect.enabled;
    for (const { animation, slot, track } of this.tracks[effect.node] ?? []) {
      const keyed = track.screenEffects?.[effect.kind];
      const clipTime = this.clipTimes[slot];
      if (!keyed || animation.frames < 1 || Number.isNaN(clipTime)) continue;
      this.frame(animation, clipTime);
      const { i, j, u } = this;
      for (const field of SCREEN_EFFECT_SCALARS) {
        const values = keyed[field];
        if (values) out[field] = values[i] * (1 - u) + values[j] * u;
      }
      for (const field of SCREEN_EFFECT_VEC3S) {
        const values = keyed[field];
        if (values) lerp3(out[field], values, i, j, u);
      }
      for (const field of SCREEN_EFFECT_VEC2S) {
        const values = keyed[field];
        if (values) {
          out[field][0] = values[i * 2] * (1 - u) + values[j * 2] * u;
          out[field][1] = values[i * 2 + 1] * (1 - u) + values[j * 2 + 1] * u;
        }
      }
      for (const field of SCREEN_EFFECT_BOOLS) {
        const values = keyed[field];
        if (values) out[field] = values[i] !== 0;
      }
      if (keyed.enabled) enabled = keyed.enabled[i] !== 0;
    }
    return this.compose(effect.node, 0) && enabled;
  }

  /**
   * Keyed `VfxVolume` channels (`weight`, `blendFactor`, `enabled`) at the posed time, into `out`.
   * Returns whether the volume is enabled and every node on its chain is active.
   */
  volumeAt(volume: VfxVolume, out: { blendFactor: number; weight: number }): boolean {
    out.blendFactor = volume.blendFactor ?? 1;
    out.weight = volume.weight;
    let enabled = volume.enabled;
    for (const { animation, slot, track } of this.tracks[volume.node] ?? []) {
      const keyed = track.volume;
      const clipTime = this.clipTimes[slot];
      if (!keyed || animation.frames < 1 || Number.isNaN(clipTime)) continue;
      this.frame(animation, clipTime);
      const { i, j, u } = this;
      if (keyed.blendFactor) {
        out.blendFactor = keyed.blendFactor[i] * (1 - u) + keyed.blendFactor[j] * u;
      }
      if (keyed.weight) {
        out.weight = keyed.weight[i] * (1 - u) + keyed.weight[j] * u;
      }
      if (keyed.enabled) enabled = keyed.enabled[i] !== 0;
    }
    return this.compose(volume.node, 0) && enabled;
  }

  /**
   * `light`'s fields at the posed time, as its node's clips key them over its authored values,
   * into `out`; whether every node on its chain is active.
   */
  lightAt(light: VfxLight, out: LightState): boolean {
    restLight(light, out);
    for (const { animation, slot, track } of this.tracks[light.node] ?? []) {
      const keyed = track.light;
      const clipTime = this.clipTimes[slot];
      if (!keyed || animation.frames < 1 || Number.isNaN(clipTime)) continue;
      this.frame(animation, clipTime);
      const { i, j, u } = this;
      for (const field of LIGHT_SCALARS) {
        const values = keyed[field];
        if (values) out[field] = values[i] * (1 - u) + values[j] * u;
      }
      if (keyed.color) lerp3(out.color, keyed.color, i, j, u);
      if (keyed.params) {
        for (let c = 0; c < 4; c++) {
          out.params[c] = keyed.params[i * 4 + c] * (1 - u) + keyed.params[j * 4 + c] * u;
        }
      }
    }
    return this.compose(light.node, 0);
  }

  /**
   * Whether node `index`'s renderer is enabled at the posed time: as its clips key it
   * (VfxNodeTrack.enabled), else as it rests (`rest`, the cooked renderer's `enabled`).
   */
  enabledAt(index: number, rest: boolean): boolean {
    let enabled = rest;
    for (const { animation, slot, track } of this.tracks[index] ?? []) {
      const clipTime = this.clipTimes[slot];
      if (!track.enabled || animation.frames < 1 || Number.isNaN(clipTime)) continue;
      this.frame(animation, clipTime);
      enabled = track.enabled[this.i] !== 0;
    }
    return enabled;
  }

  /**
   * Keyed VFXSequenceFrame channels on node `index` at the posed time, into `out`.
   * Returns whether the sequence frame component is enabled.
   */
  sequenceFrameAt(
    index: number,
    restDisplayFrame: number,
    restFirstFrame: number,
    restEnabled: boolean,
    out: { displayFrame: number; firstFrame: number },
  ): boolean {
    out.displayFrame = restDisplayFrame;
    out.firstFrame = restFirstFrame;
    let enabled = restEnabled;
    for (const { animation, slot, track } of this.tracks[index] ?? []) {
      const keyed = track.sequenceFrame;
      const clipTime = this.clipTimes[slot];
      if (!keyed || animation.frames < 1 || Number.isNaN(clipTime)) continue;
      this.frame(animation, clipTime);
      if (keyed.displayFrame) {
        out.displayFrame =
          keyed.displayFrame[this.i] * (1 - this.u) + keyed.displayFrame[this.j] * this.u;
      }
      if (keyed.firstFrame) {
        out.firstFrame =
          keyed.firstFrame[this.i] * (1 - this.u) + keyed.firstFrame[this.j] * this.u;
      }
      if (keyed.enabled) enabled = keyed.enabled[this.i] !== 0;
    }
    return enabled;
  }

  /**
   * Keyed VFXBillBoard channels on node `index` at the posed time (`out` = rotation in degrees).
   * Returns whether the billboard component is enabled.
   */
  billboardAt(
    index: number,
    restRotation: readonly [number, number, number],
    restEnabled: boolean,
    out: vec3,
  ): boolean {
    vec3.set(out, restRotation[0], restRotation[1], restRotation[2]);
    let enabled = restEnabled;
    for (const { animation, slot, track } of this.tracks[index] ?? []) {
      const keyed = track.billboard;
      const clipTime = this.clipTimes[slot];
      if (!keyed || animation.frames < 1 || Number.isNaN(clipTime)) continue;
      this.frame(animation, clipTime);
      if (keyed.rotation) lerp3(out, keyed.rotation, this.i, this.j, this.u);
      if (keyed.enabled) enabled = keyed.enabled[this.i] !== 0;
    }
    return enabled;
  }

  /** Local signed 3-axis scale of node `index` at the posed time, into `out`. */
  nodeScale(index: number, out: vec3): vec3 {
    const o = index * 3;
    return vec3.set(out, this.localScales[o], this.localScales[o + 1], this.localScales[o + 2]);
  }

  /** Local transform of node `index` at the posed time, into `out`; returns its local activity. */
  nodeLocal(index: number, out: mat4): boolean {
    mat4.copy(out, this.locals[index]);
    return this.localActive[index] === 1;
  }

  /** Whether a clip switches node `index`'s renderer on at some frame. */
  canBeEnabled(index: number, rest: boolean): boolean {
    return (
      rest || (this.tracks[index]?.some(({ track }) => track.enabled?.some((v) => v)) ?? false)
    );
  }

  /**
   * Whether every clip holds its last frame from effect time `time` on, for an effect that
   * stops at effect time `stop`.
   */
  settled(time: number, stop = Infinity): boolean {
    const done = (slot: number, from: number): boolean => {
      const animation = this.animations[slot];
      return !animation.loop && time >= from + clipLength(animation);
    };
    for (const [slot, animation] of this.animations.entries()) {
      if (!animation.sequence && !done(slot, this.start)) return false;
    }
    for (const sequence of this.sequences.values()) {
      if (sequence.end !== undefined) {
        if (!done(sequence.end, Math.max(stop, this.start))) return false;
      } else if (sequence.loop !== undefined) {
        return false;
      } else if (sequence.start !== undefined && !done(sequence.start, this.start)) {
        return false;
      }
    }
    return true;
  }

  /** Poses the nodes at effect time `time`, for an effect that stops at effect time `stop`. */
  at(time: number, stop = Infinity): void {
    if (time === this.time && stop === this.stop) return;
    this.time = time;
    this.stop = stop;
    this.clipTimes.fill(Number.NaN);
    if (time >= this.start) this.timeClips(time, stop);
    this.composed.fill(0);
    this.effect.nodes.forEach((node, index) => {
      vec3.copy(this.position, node.position);
      quat.normalize(this.rotation, node.rotation);
      vec3.copy(this.scale, node.scale);
      let active = node.active;
      for (const { animation, slot, track } of this.tracks[index]) {
        const clipTime = this.clipTimes[slot];
        if (!Number.isNaN(clipTime)) active = this.sample(animation, track, clipTime, active);
      }
      mat4.fromRotationTranslationScale(
        this.locals[index],
        this.rotation,
        this.position,
        this.scale,
      );
      this.localScales[index * 3] = this.scale[0];
      this.localScales[index * 3 + 1] = this.scale[1];
      this.localScales[index * 3 + 2] = this.scale[2];
      this.localActive[index] = active ? 1 : 0;
    });
  }

  /**
   * The transform from node `index` to the effect root at the posed time, into `out`, and
   * whether every node on its chain is active.
   */
  nodeToRoot(index: number, out: mat4): boolean {
    const active = this.compose(index, 0);
    mat4.copy(out, this.toRoot[index]);
    return active;
  }

  // Seconds into each playing clip at effect time `time` (past the delay), into clipTimes
  private timeClips(time: number, stop: number): void {
    const since = time - this.start;
    this.animations.forEach((animation, slot) => {
      if (!animation.sequence) this.clipTimes[slot] = since;
    });
    for (const { start, loop, end } of this.sequences.values()) {
      const ends = Math.max(stop, this.start);
      if (end !== undefined && time >= ends) {
        this.clipTimes[end] = time - ends;
        continue;
      }
      const loops = this.start + (start === undefined ? 0 : clipLength(this.animations[start]));
      if (loop !== undefined && time >= loops) this.clipTimes[loop] = time - loops;
      else if (start !== undefined) this.clipTimes[start] = since;
    }
  }

  private compose(index: number, depth: number): boolean {
    if (this.composed[index]) return this.chainActive[index] === 1;
    const parent = this.effect.nodes[index].parent;
    let active = this.localActive[index] === 1;
    // The depth guard stops a malformed cycle
    if (parent >= 0 && parent < this.effect.nodes.length && depth < this.effect.nodes.length) {
      active = this.compose(parent, depth + 1) && active;
      mat4.multiply(this.toRoot[index], this.toRoot[parent], this.locals[index]);
    } else {
      mat4.copy(this.toRoot[index], this.locals[index]);
    }
    this.chainActive[index] = active ? 1 : 0;
    this.composed[index] = 1;
    return active;
  }

  // The sampled frames of `animation` `time` seconds into its clip, into i, j and u
  private frame(animation: VfxAnimation, time: number): void {
    const last = Math.max(animation.frames - 1, 0);
    let frame = Math.max(0, time) * animation.speed * animation.rate;
    frame = animation.loop && last > 0 ? frame % last : Math.min(frame, last);
    this.i = Math.min(Math.floor(frame), last);
    this.j = Math.min(this.i + 1, last);
    this.u = frame - this.i;
  }

  // Writes the track's channels `time` seconds into the clip over the current local values;
  // returns the activity
  private sample(
    animation: VfxAnimation,
    track: VfxNodeTrack,
    time: number,
    active: boolean,
  ): boolean {
    if (animation.frames < 1) return active;
    this.frame(animation, time);
    const { i, j, u } = this;
    if (track.position) lerp3(this.position, track.position, i, j, u);
    if (track.scale) lerp3(this.scale, track.scale, i, j, u);
    if (track.rotation) {
      const r = track.rotation;
      quat.set(this.from, r[i * 4], r[i * 4 + 1], r[i * 4 + 2], r[i * 4 + 3]);
      quat.set(this.to, r[j * 4], r[j * 4 + 1], r[j * 4 + 2], r[j * 4 + 3]);
      quat.slerp(this.rotation, this.from, this.to, u);
      quat.normalize(this.rotation, this.rotation);
    }
    return track.active ? track.active[i] !== 0 : active;
  }
}

// Seconds a clip takes to reach its last frame
function clipLength(animation: VfxAnimation): number {
  const rate = animation.rate * animation.speed;
  return rate > 0 ? Math.max(animation.frames - 1, 0) / rate : Infinity;
}

function lerp3(out: vec3, values: number[], i: number, j: number, u: number): void {
  for (let c = 0; c < 3; c++) out[c] = values[i * 3 + c] * (1 - u) + values[j * 3 + c] * u;
}

function sampleVecOrScalar(
  values: number[],
  frames: number,
  i: number,
  j: number,
  u: number,
  out: [number, number, number],
): void {
  if (values.length >= frames * 3) {
    for (let c = 0; c < 3; c++) out[c] = values[i * 3 + c] * (1 - u) + values[j * 3 + c] * u;
  } else if (values.length > j) {
    const v = values[i] * (1 - u) + values[j] * u;
    out[0] = v;
    out[1] = v;
    out[2] = v;
  }
}
