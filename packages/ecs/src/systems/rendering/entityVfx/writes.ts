import type {
  EntityVfxAdditive,
  EntityVfxSetParams,
  EntityVfxCustomCurve,
  EntityVfxCutoff,
  EntityVfxDissolve,
  EntityVfxDissolveCurves,
} from '@renderer/assets/vfx/entityTypes';
import type { VfxCurve } from '@renderer/assets/vfx/types';
import type { RenderMaterialOverride } from '@renderer/frame/types';
import { mat3, mat4, vec3 } from 'gl-matrix';
import { evalCurve } from '../particles/curves';
import type { EntityVfxPlayback } from './playback';
import { playbackTimes } from './playback';

/**
 * The material property writes of the entity render VFX controllers, as a function of the playback
 * state. The controllers write into a material instance or property block that keeps its values
 * until written again, so a later state layers over an earlier one: the Start curves at the
 * schedule Start last reached, then the Loop curves, then the End curves — a value the later state
 * does not write holds what the earlier one left.
 */

type Vec4 = [number, number, number, number];

export interface MaterialWrites {
  keywords: string[];
  floats: Record<string, number>;
  vectors: Record<string, Vec4>;
  textures: Record<string, string>;
  alphaScale?: number;
  mainTexST?: readonly [number, number, number, number];
}

export function emptyWrites(): MaterialWrites {
  return { keywords: [], floats: {}, vectors: {}, textures: {} };
}

/** The cutoff plane for this frame: positions along `direction` (world). */
export interface CutoffFrame {
  min: number;
  max: number;
  direction: vec3;
}

export interface WorldBounds {
  min: vec3;
  max: vec3;
}

/**
 * The cutoff bounds: the direction, rotated into world space and normalized when local (so
 * cutoff distances remain in world units); then either the extent of the renderers' world
 * bounds along it, or the entity's position and `absoluteBounds * worldScale` past it.
 */
export function cutoffFrame(
  cutoff: EntityVfxCutoff,
  entityWorld: mat4,
  bounds: WorldBounds,
): CutoffFrame {
  const direction = vec3.fromValues(...cutoff.direction);
  if (cutoff.localDirection) {
    vec3.transformMat3(direction, direction, mat3.fromMat4(mat3.create(), entityWorld));
    const len = vec3.length(direction);
    if (len > 1e-6) vec3.scale(direction, direction, 1 / len);
  }
  if (cutoff.autoBounds) {
    let min = Infinity;
    let max = -Infinity;
    for (let corner = 0; corner < 8; corner++) {
      const d =
        (corner & 1 ? bounds.max : bounds.min)[0] * direction[0] +
        (corner & 2 ? bounds.max : bounds.min)[1] * direction[1] +
        (corner & 4 ? bounds.max : bounds.min)[2] * direction[2];
      min = Math.min(min, d);
      max = Math.max(max, d);
    }
    return { min, max, direction };
  }
  const worldScale = Math.hypot(entityWorld[0], entityWorld[1], entityWorld[2]) || 1;
  const min =
    entityWorld[12] * direction[0] +
    entityWorld[13] * direction[1] +
    entityWorld[14] * direction[2];
  return { min, max: min + cutoff.absoluteBounds * worldScale, direction };
}

const at = (curve: VfxCurve, schedule: number) => evalCurve(curve, schedule, 0);
const schedule = (time: number, duration: number) =>
  duration > 0 ? Math.min(Math.max(time / duration, 0), 1) : 1;
// Mathf.Repeat
const repeat = (time: number, length: number) => time - Math.floor(time / length) * length;

// _CutOffPosY is an unclamped lerp between the bounds by the cutoff curve
function writeCutoff(w: MaterialWrites, frame: CutoffFrame, curve: VfxCurve, s: number): void {
  w.floats._CutOffPosY = (frame.max - frame.min) * at(curve, s) + frame.min;
  w.vectors._CutOffDirection = [frame.direction[0], frame.direction[1], frame.direction[2], 0];
}

/**
 * The dissolve effect's writes on a renderer of the character / mixed helper type: the dissolve
 * keyword, its static parameters, and the schedule offset or the cutoff plane the curves drive.
 * `cutoff` is required when the effect has one.
 */
export function dissolveWrites(
  playback: EntityVfxPlayback & { effect: EntityVfxDissolve },
  now: number,
  cutoff: CutoffFrame | undefined,
  dissolveTexture: string | undefined,
): MaterialWrites {
  const e = playback.effect;
  const { passTime, loopTime, endTime } = playbackTimes(playback, now);
  const w = emptyWrites();
  w.keywords.push('VFX_CHARACTER_DISSOLVE');
  w.floats._UseDissolve = e.cutoff ? e.cutoffUseDissolve : 1;
  w.floats._UseCutOff = e.cutoff ? 1 : 0;
  w.floats._DissolveUVSet = e.uvSet;
  w.floats._DissolveEdgeSharp = e.edgeSharp;
  w.floats._DissolveEmissiveEdge = e.emissiveEdge;
  w.floats._DissolveUseViewUV = e.useLocalScreenUV ? 1 : 0;
  w.vectors._DissolveTex_ST = [...e.dissolveTextureST];
  w.vectors._DissolveEmissiveColor = [...e.emissiveColor];
  if (dissolveTexture) w.textures._DissolveTex = dissolveTexture;

  const value = (curves: EntityVfxDissolveCurves, s: number) => {
    if (e.cutoff && cutoff) {
      writeCutoff(w, cutoff, curves.cutoff, s);
      // The cutoff plane does the cutting; the texture threshold sits mid-range
      w.floats._DissolveScheduleOffset = 0.5;
    } else {
      w.floats._DissolveScheduleOffset = at(curves.dissolve, s);
    }
  };
  value(e.start, schedule(passTime, e.duration));
  // The controller's useLoopCurve is the data's or the cutoff's; without loop curves of its
  // own, a cutoff effect re-applies the Start curves' end (against this frame's bounds)
  if (loopTime !== undefined && (e.useLoopCurve || e.cutoff)) {
    if (e.useLoopCurve && e.loopDuration > 0) {
      value(e.loopCurves, repeat(loopTime, e.loopDuration) / e.loopDuration);
    } else {
      value(e.start, 1);
    }
  }
  if (endTime !== undefined && e.endDuration > 0) value(e.end, schedule(endTime, e.endDuration));
  return w;
}

// A custom curve's value, per ShaderPropertyType
export function writeCustom(
  w: MaterialWrites,
  curves: readonly EntityVfxCustomCurve[],
  s: number,
): void {
  for (const c of curves) {
    if (c.kind === 'float') {
      const v = at(c.curve, s);
      w.floats[c.property] = c.range ? Math.min(Math.max(v, c.range[0]), c.range[1]) : v;
    } else {
      const v = c.curves.map((curve) => at(curve, s)) as Vec4;
      w.vectors[c.kind === 'textureST' ? `${c.property}_ST` : c.property] = v;
    }
  }
}

/**
 * The additive effect's writes into the overlay material. The controller only writes into a
 * material instance of its own, which it makes when a curve or the vertex color asks for one;
 * otherwise the overlay draws the preset material as it is.
 */
export function additiveWrites(
  playback: EntityVfxPlayback & { effect: EntityVfxAdditive },
  now: number,
  cutoff: CutoffFrame | undefined,
  meshHasVfxVertColor = false,
): MaterialWrites {
  const e = playback.effect;
  const w = emptyWrites();
  // Enable mesh vertex color when the preset turns it on or when the asset opts in for meshes
  // carrying a vertex color stream.
  const enableMeshVertColor = e.enableVertColorIfMeshHasVFXVertColor && meshHasVfxVertColor;
  const useVertColor = e.vertColorFromPreset || enableMeshVertColor;
  const instance = useVertColor || e.useStartCurve || e.useLoopCurve || e.useEndCurve;
  if (!instance) return w;
  if (useVertColor) w.floats._DisableParticleInstanceColor = 1;
  if (enableMeshVertColor && !e.vertColorFromPreset) w.floats._DisableVertColor = 0;
  const { passTime, loopTime, endTime } = playbackTimes(playback, now);

  const opacity = (curve: VfxCurve, s: number) => {
    const v = at(curve, s);
    w.floats._TintColorAlpha = v;
    w.floats._VFXColorAlpha = v;
  };
  const dissolve = (curve: VfxCurve, s: number) => {
    if (!e.useDissolveCurve) return;
    const v = at(curve, s);
    w.floats._DissolveScheduleOffset = v;
    w.floats._SpecialDissolveScheduleOffset = v;
  };

  if (e.useStartCurve) {
    const s = schedule(passTime, e.duration);
    opacity(e.start.opacity, s);
    dissolve(e.start.dissolve, s);
    if (e.useScanCurve) w.floats._ScanLineSchedule = at(e.start.scan, s);
    if (e.cutoff && cutoff) writeCutoff(w, cutoff, e.start.cutoff, s);
    writeCustom(w, e.start.custom, s);
  }
  if (loopTime !== undefined && e.useLoopCurve && e.loopDuration > 0) {
    const s = repeat(loopTime, e.loopDuration) / e.loopDuration;
    opacity(e.loopCurves.opacity, s);
    dissolve(e.loopCurves.dissolve, s);
    writeCustom(w, e.loopCurves.custom, s);
  }
  if (endTime !== undefined && e.endDuration > 0) {
    const s = schedule(endTime, e.endDuration);
    opacity(e.end.opacity, s);
    dissolve(e.end.dissolve, s);
    writeCustom(w, e.end.custom, s);
  }
  return w;
}

/**
 * The set-params effect's writes: the Start curves at the schedule last reached, then the Loop
 * curves, then the End curves — at 1 once it has stopped for good (its final stop). The vectors go
 * to the renderers its mask selects, the floats to every renderer of the helper (every material,
 * no mask).
 */
export function setParamsWrites(
  playback: EntityVfxPlayback & { effect: EntityVfxSetParams },
  now: number,
): { masked: MaterialWrites; everyRenderer: MaterialWrites } {
  const e = playback.effect;
  const w = emptyWrites();
  const { passTime, loopTime, endTime } = playbackTimes(playback, now);
  writeCustom(w, e.start, schedule(passTime, e.duration));
  if (loopTime !== undefined && e.useLoopCurve && e.loopDuration > 0) {
    writeCustom(w, e.loopCurves, repeat(loopTime, e.loopDuration) / e.loopDuration);
  }
  if (playback.finalAt !== undefined) writeCustom(w, e.end, 1);
  else if (endTime !== undefined && e.endDuration > 0) {
    writeCustom(w, e.end, schedule(endTime, e.endDuration));
  }
  const everyRenderer = emptyWrites();
  everyRenderer.floats = w.floats;
  w.floats = {};
  return { masked: w, everyRenderer };
}

/** Later writes win; keywords accumulate. */
export function mergeWrites(target: MaterialWrites, source: RenderMaterialOverride): void {
  for (const k of source.keywords) if (!target.keywords.includes(k)) target.keywords.push(k);
  Object.assign(target.floats, source.floats);
  Object.assign(target.vectors, source.vectors);
  Object.assign(target.textures, source.textures);
  if (source.alphaScale !== undefined) {
    target.alphaScale = (target.alphaScale ?? 1) * source.alphaScale;
  }
  if (source.mainTexST !== undefined) {
    target.mainTexST = source.mainTexST;
  }
}
