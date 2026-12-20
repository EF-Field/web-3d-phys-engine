import type { VfxCurve, VfxCurve3, VfxGradient } from '@renderer/assets/vfx/types';

/**
 * Evaluation of the cooked MinMaxCurve / MinMaxGradient. Curves arrive pre-sampled at evenly
 * spaced normalized times (first and last included) and are read by linear interpolation.
 * `t` is the curve's normalized time (clamped to [0, 1]); `r` is the lerp factor a random mode
 * uses — one per particle (or per emission for an emitter-level curve), in [0, 1).
 */

function sample(samples: ArrayLike<number>, t: number): number {
  const last = samples.length - 1;
  if (last <= 0) return last === 0 ? samples[0] : 0;
  const x = (t <= 0 ? 0 : t >= 1 ? 1 : t) * last;
  const i = Math.min(Math.floor(x), last - 1);
  const f = x - i;
  return samples[i] + (samples[i + 1] - samples[i]) * f;
}

export function evalCurve(curve: VfxCurve, t: number, r: number): number {
  switch (curve.kind) {
    case 'const':
      return curve.value;
    case 'randomConst':
      return curve.min + (curve.max - curve.min) * r;
    case 'curve':
      return sample(curve.samples, t) * curve.scale;
    case 'randomCurve': {
      const a = sample(curve.min, t);
      return (a + (sample(curve.max, t) - a) * r) * curve.scale;
    }
  }
}

/**
 * `curve` with its scalar and minScalar replaced, as an animation clip keys a MinMaxCurve: the
 * scalar is a constant's value, a random range's top or a curve's multiplier, the minScalar a
 * random range's bottom. NaN keeps the authored value.
 */
export function evalKeyedCurve(
  curve: VfxCurve,
  t: number,
  r: number,
  scalar: number,
  minScalar: number,
): number {
  const keyed = !Number.isNaN(scalar);
  switch (curve.kind) {
    case 'const':
      return keyed ? scalar : curve.value;
    case 'randomConst': {
      const min = Number.isNaN(minScalar) ? curve.min : minScalar;
      const max = keyed ? scalar : curve.max;
      return min + (max - min) * r;
    }
    case 'curve':
      return sample(curve.samples, t) * (keyed ? scalar : curve.scale);
    case 'randomCurve': {
      const a = sample(curve.min, t);
      return (a + (sample(curve.max, t) - a) * r) * (keyed ? scalar : curve.scale);
    }
  }
}

/** Component `axis` (0 x, 1 y, 2 z) of a 3D curve; a non-separate curve is uniform. */
export function evalCurve3(curve: VfxCurve3, axis: number, t: number, r: number): number {
  if (!curve.separate) return evalCurve(curve.x, t, r);
  return evalCurve(axis === 0 ? curve.x : axis === 1 ? curve.y : curve.z, t, r);
}

/** Whether a curve is the constant zero (a module term that can be skipped). */
export function isZeroCurve(curve: VfxCurve | undefined): boolean {
  if (!curve) return true;
  switch (curve.kind) {
    case 'const':
      return curve.value === 0;
    case 'randomConst':
      return curve.min === 0 && curve.max === 0;
    case 'curve':
    case 'randomCurve':
      return curve.scale === 0;
  }
}

function sampleRGBA(
  samples: ArrayLike<number>,
  t: number,
  out: Float32Array,
  o: number,
  weight: number,
  accumulate: boolean,
): void {
  const last = samples.length / 4 - 1;
  let i = 0;
  let f = 0;
  if (last > 0) {
    const x = (t <= 0 ? 0 : t >= 1 ? 1 : t) * last;
    i = Math.min(Math.floor(x), last - 1);
    f = x - i;
  }
  const a = i * 4;
  const b = last > 0 ? a + 4 : a;
  for (let c = 0; c < 4; c++) {
    const v = (samples[a + c] + (samples[b + c] - samples[a + c]) * f) * weight;
    out[o + c] = accumulate ? out[o + c] + v : v;
  }
}

/** Writes the gradient's RGBA at `t` into out[o..o+3]. */
export function evalGradient(
  gradient: VfxGradient,
  t: number,
  r: number,
  out: Float32Array,
  o: number,
): void {
  switch (gradient.kind) {
    case 'color':
      out[o] = gradient.color[0];
      out[o + 1] = gradient.color[1];
      out[o + 2] = gradient.color[2];
      out[o + 3] = gradient.color[3];
      return;
    case 'randomColor':
      for (let c = 0; c < 4; c++) {
        out[o + c] = gradient.min[c] + (gradient.max[c] - gradient.min[c]) * r;
      }
      return;
    case 'gradient':
      sampleRGBA(gradient.samples, t, out, o, 1, false);
      return;
    case 'randomGradient':
      sampleRGBA(gradient.min, t, out, o, 1 - r, false);
      sampleRGBA(gradient.max, t, out, o, r, true);
      return;
    case 'randomFromGradient':
      sampleRGBA(gradient.samples, r, out, o, 1, false);
      return;
  }
}
