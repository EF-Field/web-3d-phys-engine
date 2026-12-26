import type {
  VfxAnimation,
  VfxEffect,
  VfxLight,
  VfxNodeTrack,
  VfxSceneDark,
  VfxScreenEffect,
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

/** A VFXSceneDark's fields at one time (VfxSceneDark). */
export interface SceneDarkState {
  dark: number;
  color: vec3;
  saturation: number | null;
}

/** A VFXPP component's fields at one time (VfxScreenEffect; what its kind does not have stays). */
export interface ScreenEffectState {
  intensity: number;
  power: number;
  smoothness: number;
  color: vec3;
}

/** `effect`'s authored fields into `out`. */
export function restScreenEffect(effect: VfxScreenEffect, out: ScreenEffectState): void {
  out.intensity = effect.intensity;
  if (effect.kind === 'radialBlur') out.power = effect.power;
  if (effect.kind === 'vignette') {
    out.smoothness = effect.smoothness;
    vec3.copy(out.color, effect.color);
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
  out.falloffExponent = light.shading.falloffExponent;
  for (let c = 0; c < 4; c++) out.params[c] = light.shading.params[c];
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
      const phases = this.sequences.get(sequence.id) ?? {};
      phases[sequence.phase] ??= slot;
      this.sequences.set(sequence.id, phases);
    });
    this.locals = Array.from({ length: count }, () => mat4.create());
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

  /** `motor` at the posed time, as its node's clips key it; none while it is off. */
  windAt(motor: VfxWindMotor): VfxWindMotor | undefined {
    const now = { ...motor };
    for (const { animation, slot, track } of this.tracks[motor.node] ?? []) {
      const keyed = track.wind;
      const clipTime = this.clipTimes[slot];
      if (!keyed || animation.frames < 1 || Number.isNaN(clipTime)) continue;
      this.frame(animation, clipTime);
      const { i, j, u } = this;
      const between = (values: number[]) => values[i] * (1 - u) + values[j] * u;
      if (keyed.speed) now.speed = between(keyed.speed);
      if (keyed.ramp) now.ramp = between(keyed.ramp);
      if (keyed.radius && now.shape === 'ball') now.radius = between(keyed.radius);
      if (keyed.inward) now.inward = keyed.inward[i] !== 0;
      if (keyed.enabled) now.enabled = keyed.enabled[i] !== 0;
    }
    return this.compose(motor.node, 0) && now.enabled && now.speed !== 0 ? now : undefined;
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
      if (keyed.intensity) out.intensity = keyed.intensity[i] * (1 - u) + keyed.intensity[j] * u;
      if (keyed.power) out.power = keyed.power[i] * (1 - u) + keyed.power[j] * u;
      if (keyed.smoothness) {
        out.smoothness = keyed.smoothness[i] * (1 - u) + keyed.smoothness[j] * u;
      }
      if (keyed.color) lerp3(out.color, keyed.color, i, j, u);
      if (keyed.enabled) enabled = keyed.enabled[i] !== 0;
    }
    return this.compose(effect.node, 0) && enabled;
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
