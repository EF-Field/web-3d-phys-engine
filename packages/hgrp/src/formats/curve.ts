// The two shapes the cook writes a UnityEngine.AnimationCurve in, both read into the engine's
// one curve model (hermiteCurve): the export's serialized object, copied verbatim into the
// gameplay settings, and the key tuples hgrp-cook weather writes.
import { type Curve, hermiteCurve } from '@animation/curve';

// A serialized AnimationCurve. Slopes are numbers, or "Infinity" / "-Infinity" where the export
// wrote a non-finite float as a string.
export interface UnityAnimationCurve {
  m_Curve: {
    time: number;
    value: number;
    inSlope: number | string;
    outSlope: number | string;
    // WeightedMode: bit 1 the in side weighted, bit 2 the out side
    weightedMode: number;
    inWeight?: number;
    outWeight?: number;
  }[];
  m_PreInfinity: number;
  m_PostInfinity: number;
}

// Keys as (time, value, in slope, out slope), clamped outside them, and for a key with a
// weighted side its in and out weights (null: that side unweighted). JSON has no infinity: a
// constant tangent's infinite slope arrives as null.
export interface UnityCurveKeys {
  keys: readonly (
    | readonly [time: number, value: number, inSlope: number | null, outSlope: number | null]
    | readonly [
        time: number,
        value: number,
        inSlope: number | null,
        outSlope: number | null,
        inWeight: number | null,
        outWeight: number | null,
      ]
  )[];
}

// The serialized wrap modes are Unity's internal ones (0 ping-pong, 1 repeat, 2 clamp, 8 clamp
// forever — the same holding of the end keys, as a curve evaluates it)
const CLAMPS = [2, 8];

/** The curve a serialized AnimationCurve evaluates; only the wrap modes hermiteCurve models are accepted. */
export function unityCurve(raw: UnityAnimationCurve, name: string): Curve {
  for (const wrap of [raw.m_PreInfinity, raw.m_PostInfinity]) {
    if (!CLAMPS.includes(wrap)) {
      throw new Error(`[hgrp] ${name}: curve wrap mode ${wrap} is not supported`);
    }
  }
  return hermiteCurve(
    raw.m_Curve.map((key) => ({
      time: key.time,
      value: key.value,
      inSlope: Number(key.inSlope),
      outSlope: Number(key.outSlope),
      inWeight: key.weightedMode & 1 ? key.inWeight : undefined,
      outWeight: key.weightedMode & 2 ? key.outWeight : undefined,
    })),
  );
}

/** The curve of key tuples. */
export function curveFromKeys({ keys }: UnityCurveKeys, name: string): Curve {
  if (keys.length === 0) throw new Error(`[hgrp] ${name}: a curve needs at least one key`);
  const slope = (value: number | null) => value ?? Infinity;
  return hermiteCurve(
    keys.map(([time, value, inSlope, outSlope, inWeight, outWeight]) => ({
      time,
      value,
      inSlope: slope(inSlope),
      outSlope: slope(outSlope),
      inWeight: inWeight ?? undefined,
      outWeight: outWeight ?? undefined,
    })),
  );
}
