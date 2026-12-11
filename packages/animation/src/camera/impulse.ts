import { quat, vec3 } from 'gl-matrix';
import type { Curve } from '../curve';

/** One axis of a noise octave: a cosine at `frequency` when `constant`, else gradient noise. */
export interface NoiseAxis {
  frequency: number;
  amplitude: number;
  constant: boolean;
}

export interface NoiseOctave {
  x: NoiseAxis;
  y: NoiseAxis;
  z: NoiseAxis;
}

/**
 * The raw signal a shake plays: curves over `duration` seconds moving the camera (a fixed
 * signal), or noise octaves moving and turning it (Euler degrees about x, y, z), with no end.
 */
export type ShakeSignal =
  | { kind: 'fixed'; duration: number; x?: Curve; y?: Curve; z?: Curve }
  | { kind: 'noise'; position: readonly NoiseOctave[]; orientation: readonly NoiseOctave[] };

/** How strong a shake is over its life: rises, holds, falls (each in seconds). */
export interface ShakeEnvelope {
  attack: number;
  sustain: number;
  decay: number;
  // Over the attack / decay, 0..1 of it; absent, an exponential ease
  attackShape?: Curve;
  decayShape?: Curve;
  holdForever: boolean;
}

/**
 * A camera shake an impact sets off (Cinemachine's impulse definition, its legacy kind): the
 * signal at `frequency` times its own rate, `amplitude` times its size, looped over or stretched
 * to the envelope's length, started at a random point of a noise when `randomize`. It reaches
 * the camera in full within `radius` of where it starts and fades out over `dissipation`
 * further.
 */
export interface CameraImpulse {
  signal: ShakeSignal;
  amplitude: number;
  frequency: number;
  repeat: 'loop' | 'stretch';
  randomize: boolean;
  envelope: ShakeEnvelope;
  radius: number;
  dissipation: { mode: 'linear' | 'soft' | 'exponential'; distance: number };
}

// Cinemachine's Damper: the residual after `dampTime` is 1%
const NEGLIGIBLE_RESIDUAL = Math.log(100);
const EPSILON = 1e-4;

function damp(initial: number, dampTime: number, deltaTime: number): number {
  if (dampTime < EPSILON || Math.abs(initial) < EPSILON) return initial;
  return initial * (1 - Math.exp((-NEGLIGIBLE_RESIDUAL * deltaTime) / dampTime));
}

/** The envelope's strength `age` seconds into the shake. */
export function envelopeAt(envelope: ShakeEnvelope, age: number): number {
  if (age < 0) return 0;
  const { attack, sustain, decay } = envelope;
  if (age < attack && attack > EPSILON) {
    return envelope.attackShape ? envelope.attackShape(age / attack) : damp(1, attack, age);
  }
  let t = age - attack;
  if (envelope.holdForever || t < sustain) return 1;
  t -= sustain;
  if (t < decay && decay > EPSILON) {
    return envelope.decayShape ? envelope.decayShape(t / decay) : 1 - damp(1, decay, t);
  }
  return 0;
}

/** Seconds the shake lasts; Infinity when it holds forever. */
export function impulseLength(impulse: CameraImpulse): number {
  const { attack, sustain, decay, holdForever } = impulse.envelope;
  return holdForever ? Infinity : attack + sustain + decay;
}

/** How much of the shake reaches a camera `distance` metres from where it started. */
export function distanceDecay(impulse: CameraImpulse, distance: number): number {
  const radius = Math.max(impulse.radius, 0);
  if (distance < radius) return 1;
  const past = distance - radius;
  const { mode, distance: reach } = impulse.dissipation;
  if (past >= reach) return 0;
  switch (mode) {
    case 'linear':
      return 1 - past / reach;
    case 'soft':
      return 0.5 * (1 + Math.cos(Math.PI * (past / reach)));
    case 'exponential':
      return 1 - damp(1, reach, past);
  }
}

/** Where a noise starts when it is randomized: anywhere along it. */
export function randomizedStart(impulse: CameraImpulse, random: number): number {
  return impulse.randomize && impulse.signal.kind === 'noise' ? (random * 2 - 1) * 1000 : 0;
}

const turn = vec3.create();

/**
 * The shake `age` seconds in, as the signal's own axes give it (a left-handed y-up frame: x
 * right, z forward): `position` in metres and `rotation`, scaled by `strength` — the envelope
 * times the distance decay. `start` shifts a randomized noise along itself. False when nothing
 * moves.
 */
export function sampleImpulse(
  impulse: CameraImpulse,
  age: number,
  start: number,
  strength: number,
  position: vec3,
  rotation: quat,
): boolean {
  vec3.zero(position);
  quat.identity(rotation);
  if (strength === 0) return false;
  const { signal } = impulse;
  let time = start + age * impulse.frequency;
  if (signal.kind === 'fixed') {
    const length = impulseLength(impulse);
    if (signal.duration > 0) {
      if (impulse.repeat === 'loop') time %= signal.duration;
      else if (length > EPSILON && Number.isFinite(length)) {
        time *= signal.duration / length;
      }
    }
    vec3.set(position, signal.x?.(time) ?? 0, signal.y?.(time) ?? 0, signal.z?.(time) ?? 0);
  } else {
    octaves(signal.position, time, position);
    octaves(signal.orientation, time, turn);
    // Unity's Quaternion.Euler turns about z, then x, then y: y · x · z
    quat.fromEuler(rotation, turn[0], turn[1], turn[2], 'yxz');
  }
  const gain = impulse.amplitude * strength;
  vec3.scale(position, position, gain);
  slerpUnclamped(rotation, gain);
  return true;
}

function octaves(list: readonly NoiseOctave[], time: number, out: vec3): vec3 {
  vec3.zero(out);
  for (const octave of list) {
    out[0] += noiseAxis(octave.x, time);
    out[1] += noiseAxis(octave.y, time);
    out[2] += noiseAxis(octave.z, time);
  }
  return out;
}

function noiseAxis(axis: NoiseAxis, time: number): number {
  const t = axis.frequency * time;
  if (axis.constant) return Math.cos(t * 2 * Math.PI) * axis.amplitude * 0.5;
  return (perlin(t) - 0.5) * axis.amplitude;
}

// Quaternion.SlerpUnclamped(identity, q, t): the rotation's angle times t about its axis
function slerpUnclamped(q: quat, t: number): void {
  const w = Math.min(1, Math.max(-1, q[3]));
  const half = Math.acos(Math.abs(w));
  const s = Math.sin(half);
  if (s < 1e-6) {
    quat.identity(q);
    return;
  }
  const sign = w < 0 ? -1 : 1;
  const k = Math.sin(half * t) / s;
  quat.set(q, q[0] * k * sign, q[1] * k * sign, q[2] * k * sign, Math.cos(half * t));
}

// Ken Perlin's improved noise along y = 0, in 0..1 (0.5 at whole numbers)
const PERMUTATION = [
  151, 160, 137, 91, 90, 15, 131, 13, 201, 95, 96, 53, 194, 233, 7, 225, 140, 36, 103, 30, 69, 142,
  8, 99, 37, 240, 21, 10, 23, 190, 6, 148, 247, 120, 234, 75, 0, 26, 197, 62, 94, 252, 219, 203,
  117, 35, 11, 32, 57, 177, 33, 88, 237, 149, 56, 87, 174, 20, 125, 136, 171, 168, 68, 175, 74, 165,
  71, 134, 139, 48, 27, 166, 77, 146, 158, 231, 83, 111, 229, 122, 60, 211, 133, 230, 220, 105, 92,
  41, 55, 46, 245, 40, 244, 102, 143, 54, 65, 25, 63, 161, 1, 216, 80, 73, 209, 76, 132, 187, 208,
  89, 18, 169, 200, 196, 135, 130, 116, 188, 159, 86, 164, 100, 109, 198, 173, 186, 3, 64, 52, 217,
  226, 250, 124, 123, 5, 202, 38, 147, 118, 126, 255, 82, 85, 212, 207, 206, 59, 227, 47, 16, 58,
  17, 182, 189, 28, 42, 223, 183, 170, 213, 119, 248, 152, 2, 44, 154, 163, 70, 221, 153, 101, 155,
  167, 43, 172, 9, 129, 22, 39, 253, 19, 98, 108, 110, 79, 113, 224, 232, 178, 185, 112, 104, 218,
  246, 97, 228, 251, 34, 242, 193, 238, 210, 144, 12, 191, 179, 162, 241, 81, 51, 145, 235, 249, 14,
  239, 107, 49, 192, 214, 31, 181, 199, 106, 157, 184, 84, 204, 176, 115, 121, 50, 45, 127, 4, 150,
  254, 138, 236, 205, 93, 222, 114, 67, 29, 24, 72, 243, 141, 128, 195, 78, 66, 215, 61, 156, 180,
];
const P = Uint8Array.from({ length: 512 }, (_, i) => PERMUTATION[i & 255]);

function grad(hash: number, x: number): number {
  // y = 0: the 2D gradients' x components
  switch (hash & 3) {
    case 0:
    case 2:
      return x;
    default:
      return -x;
  }
}

function perlin(x: number): number {
  const xi = Math.floor(x) & 255;
  const xf = x - Math.floor(x);
  const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
  const a = P[P[xi]];
  const b = P[P[xi + 1]];
  const n = grad(a, xf) + u * (grad(b, xf - 1) - grad(a, xf));
  return 0.5 + 0.5 * n;
}
