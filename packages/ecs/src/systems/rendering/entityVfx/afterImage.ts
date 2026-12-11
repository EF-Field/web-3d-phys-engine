import type { EntityVfxAfterImage } from '@renderer/assets/vfx/entityTypes';
import { evalCurve } from '../particles/curves';
import type { EntityVfxEvent } from './playback';
import { emptyWrites, MaterialWrites, writeCustom } from './writes';

/**
 * EntityVFXAfterImageController, folded from the play / stop calls of one helper instead of
 * ticked, like the other controllers (playback.ts): which ghosts exist at clock time `now`.
 *
 * Play restarts the capture schedule (ghosts already left keep fading). While the effect is in
 * Start it captures at each scheduled time; Start ends past the last one (`_GetDuration`), or at
 * a stop. A stop that is not forced only ends the capturing; a forced one also releases every
 * ghost alive. Each ghost lives `lifeTime` from its capture.
 */

export interface AfterImageCapture {
  // The play the capture belongs to, and its index in that play's schedule: its identity
  playAt: number;
  index: number;
  // Clock time of the capture
  at: number;
}

// _GetNextCaptureTime over a whole play: the capture times after its start
function schedule(effect: EntityVfxAfterImage, until: number): number[] {
  if (effect.timeMode === 1) return effect.timeBurst;
  const times: number[] = [];
  if (effect.timeInterval <= 0) return times;
  const end = effect.loop ? until : effect.duration;
  for (let k = 0; k * effect.timeInterval <= end; k++) times.push(k * effect.timeInterval);
  return times;
}

/** The ghosts of the effect `name` alive at `now`, oldest first. */
export function afterImageCaptures(
  effect: EntityVfxAfterImage,
  calls: readonly EntityVfxEvent[],
  now: number,
): AfterImageCapture[] {
  // Array.prototype.sort is stable: calls at one time apply in the order they were made
  const due = calls
    .filter((call) => call.name === effect.name && call.at <= now)
    .sort((a, b) => a.at - b.at);
  const alive: AfterImageCapture[] = [];
  due.forEach((call, i) => {
    if (call.kind === 'stop') {
      // Every ghost alive was captured before it
      if (call.force) alive.length = 0;
      return;
    }
    // Start runs until the next call to the effect (a replay restarts it, a stop ends it)
    const next = due[i + 1]?.at;
    schedule(effect, (next ?? now) - call.at).forEach((offset, index) => {
      const at = call.at + offset;
      if (next === undefined ? at <= now : at < next) alive.push({ playAt: call.at, index, at });
    });
  });
  return alive.filter((capture) => now < capture.at + effect.lifeTime);
}

export type AfterImageWrites = MaterialWrites & { renderQueue?: number };

/** ApplyCurveToMaterials: a ghost material's writes at its age. */
export function afterImageWrites(effect: EntityVfxAfterImage, age: number): AfterImageWrites {
  const s = effect.lifeTime > 0 ? Math.min(Math.max(age / effect.lifeTime, 0), 1) : 1;
  const w: AfterImageWrites = emptyWrites();
  w.floats._TintColorAlpha = evalCurve(effect.opacity, s, 0);
  w.floats._DissolveScheduleOffset = evalCurve(effect.dissolve, s, 0);
  writeCustom(w, effect.custom, s);
  if (effect.renderQueue !== undefined) {
    w.renderQueue = effect.renderQueue;
  }
  return w;
}

/** ApplyCurveToMaterials: a ghost outline material's writes (`opacityCurveOutline` / `customCurvesOutline`) at its age. */
export function afterImageOutlineWrites(
  effect: EntityVfxAfterImage,
  age: number,
): AfterImageWrites {
  const s = effect.lifeTime > 0 ? Math.min(Math.max(age / effect.lifeTime, 0), 1) : 1;
  const w: AfterImageWrites = emptyWrites();
  if (effect.opacityCurveOutline) {
    w.floats._TintColorAlpha = evalCurve(effect.opacityCurveOutline, s, 0);
  }
  if (effect.customCurvesOutline) {
    writeCustom(w, effect.customCurvesOutline, s);
  }
  if (effect.renderQueue !== undefined) {
    w.renderQueue = effect.renderQueue;
  }
  return w;
}
