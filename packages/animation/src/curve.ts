/**
 * A keyframed scalar curve, the model of Unity's AnimationCurve: between two keys the value
 * follows the cubic Hermite spline through their values with the outgoing slope of the first
 * and the incoming slope of the second. A weighted tangent (Unity's WeightedMode) also says how
 * far along the span its handle reaches, as a fraction of the span: the span is then the 2D
 * cubic Bézier through the keys and their handles, evaluated at the parameter whose time is the
 * one asked for. An unweighted side reaches 1/3, where the Bézier is the Hermite spline.
 * An infinite slope on either side holds the first key's value up to the second (a step).
 * Outside the keys the curve holds the end values (Unity's ClampForever wrap).
 */
export interface CurveKey {
  time: number;
  value: number;
  // Value per unit of time, entering and leaving the key
  inSlope: number;
  outSlope: number;
  // A weighted side's handle length in fractions of the span; absent, the side is unweighted
  inWeight?: number;
  outWeight?: number;
}

const UNWEIGHTED = 1 / 3;

export type Curve = (time: number) => number;

/** A curve through `keys`, which must be ascending in time and at least one. */
export function hermiteCurve(keys: readonly CurveKey[]): Curve {
  if (keys.length === 0) throw new Error('A curve needs at least one key');
  for (let i = 1; i < keys.length; i++) {
    if (!(keys[i].time > keys[i - 1].time)) {
      throw new Error(`Curve keys are not ascending at key ${i} (time ${keys[i].time})`);
    }
  }
  const sorted = keys.map((key) => ({ ...key }));
  return (time) => evaluateHermite(sorted, time);
}

function evaluateHermite(keys: readonly CurveKey[], time: number): number {
  const last = keys.length - 1;
  if (time <= keys[0].time) return keys[0].value;
  if (time >= keys[last].time) return keys[last].value;
  let hi = 1;
  while (keys[hi].time < time) hi++;
  const a = keys[hi - 1];
  const b = keys[hi];
  if (!Number.isFinite(a.outSlope) || !Number.isFinite(b.inSlope)) return a.value;
  const span = b.time - a.time;
  if (a.outWeight !== undefined || b.inWeight !== undefined) {
    return evaluateBezier(a, b, (time - a.time) / span);
  }
  const t = (time - a.time) / span;
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    (2 * t3 - 3 * t2 + 1) * a.value +
    (t3 - 2 * t2 + t) * span * a.outSlope +
    (-2 * t3 + 3 * t2) * b.value +
    (t3 - t2) * span * b.inSlope
  );
}

// A weighted span at `x`, its time as a fraction of the span: the Bézier with handles at
// (w·span, w·span·slope) from each key, normalized to a unit span
function evaluateBezier(a: CurveKey, b: CurveKey, x: number): number {
  const span = b.time - a.time;
  const wa = a.outWeight ?? UNWEIGHTED;
  const wb = b.inWeight ?? UNWEIGHTED;
  const x1 = wa;
  const x2 = 1 - wb;
  const y0 = a.value;
  const y1 = a.value + wa * span * a.outSlope;
  const y2 = b.value - wb * span * b.inSlope;
  const y3 = b.value;
  const bezier = (p0: number, p1: number, p2: number, p3: number, u: number) => {
    const v = 1 - u;
    return v * v * v * p0 + 3 * v * v * u * p1 + 3 * v * u * u * p2 + u * u * u * p3;
  };
  // x(u) is monotonic for handles within the span: bisect it, Newton steps where they stay inside
  let lo = 0;
  let hi = 1;
  let u = x;
  for (let i = 0; i < 32; i++) {
    const error = bezier(0, x1, x2, 1, u) - x;
    if (Math.abs(error) < 1e-7) break;
    if (error > 0) hi = u;
    else lo = u;
    const v = 1 - u;
    const slope = 3 * v * v * x1 + 6 * v * u * (x2 - x1) + 3 * u * u * (1 - x2);
    const next = slope > 1e-9 ? u - error / slope : -1;
    u = next > lo && next < hi ? next : (lo + hi) / 2;
  }
  return bezier(y0, y1, y2, y3, u);
}
