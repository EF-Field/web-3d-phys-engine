import type { FacialRegion, FacialRig, FacialSampler } from './facial';

/**
 * Lip sync: the vowels a recorded voice speaks, heard from its sound alone. Each frame's spectral
 * envelope (linear prediction) is compared with those of the five vowels, worked out from their
 * formants, and how far the mouth opens is how loud the voice is against its own loudest.
 */

export const VOWELS = ['a', 'i', 'u', 'e', 'o'] as const;
export type Vowel = (typeof VOWELS)[number];

/** A voice as the mouth follows it: a weight per vowel and frame, together 0 (shut) to 1. */
export interface SpeechTrack {
  // Frames a second, the first at time 0
  rate: number;
  weights: Record<Vowel, Float32Array>;
}

// The first three formants of an adult man's vowels, Hz; a shorter vocal tract raises them all
// alike. Those above lie where a uniform tract has them. The `u` of Japanese is said at the front
// of the mouth and that of Chinese at the back, the lips round: two sounds, one mouth
const FORMANTS: readonly { vowel: Vowel; hz: readonly [number, number, number] }[] = [
  { vowel: 'a', hz: [730, 1150, 2500] },
  { vowel: 'i', hz: [280, 2250, 2900] },
  { vowel: 'u', hz: [320, 1300, 2300] },
  { vowel: 'u', hz: [320, 720, 2400] },
  { vowel: 'e', hz: [480, 1900, 2550] },
  { vowel: 'o', hz: [460, 800, 2500] },
];
const UNIFORM_SPACING = 1000;
// From a deep voice to a small child's
const TRACT_SCALES = Array.from({ length: 14 }, (_, k) => 0.9 + k * 0.05);

// The sound is brought down to about this rate, which keeps what tells vowels apart
const ANALYSIS_RATE = 11000;
const FRAME_RATE = 60;
const WINDOW_SECONDS = 0.03;
const PRE_EMPHASIS = 0.97;
const CEPSTRA = 12;
// How decidedly the nearest vowel wins over the others
const SHARPNESS = 6;
// Loudness against the voice's loudest, dB: where the mouth starts to open and is fully open
const SHUT_DB = -32;
const OPEN_DB = -9;
// Nothing in a file quieter than this is a voice, dB of full scale
const SILENT_DB = -60;
// Neighbouring samples of a voiced sound are alike, of a hiss they are not
const HISS = 0.3;
const VOICED = 0.7;
// The time a mouth takes between two shapes: the deviation of the smoothing, seconds
const SMOOTHING = 0.035;

const clamp01 = (x: number) => Math.min(Math.max(x, 0), 1);

function smoothstep(from: number, to: number, x: number): number {
  const t = clamp01((x - from) / (to - from));
  return t * t * (3 - 2 * t);
}

/** Every `factor`th sample, what would alias filtered out (a windowed sinc). */
function decimate(samples: Float32Array, factor: number): Float32Array {
  if (factor === 1) return samples;
  const half = factor * 8;
  const taps = Float32Array.from({ length: half * 2 + 1 }, (_, k) => {
    const x = ((k - half) / factor) * 0.9;
    const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    return sinc * (0.5 + 0.5 * Math.cos((Math.PI * (k - half)) / (half + 1)));
  });
  const sum = taps.reduce((a, b) => a + b, 0);
  const out = new Float32Array(Math.floor(samples.length / factor));
  for (let n = 0; n < out.length; n++) {
    const first = n * factor - half;
    let value = 0;
    for (let k = Math.max(0, -first); k < taps.length && first + k < samples.length; k++) {
      value += taps[k] * samples[first + k];
    }
    out[n] = value / sum;
  }
  return out;
}

/**
 * The cepstrum of a vowel's envelope, times its index: the weighting that compares the slopes of
 * two spectra, so peaks count and the voice's overall tilt hardly does. For resonances it is a
 * plain sum, and for a predictor (`predictorCepstrum`) a recursion.
 */
function vowelCepstrum(hz: readonly number[], scale: number, rate: number): Float32Array {
  const out = new Float32Array(CEPSTRA);
  for (let formant = 0; ; formant++) {
    const centre = (hz[formant] ?? UNIFORM_SPACING * (formant + 0.5)) * scale;
    if (centre >= rate / 2) return out;
    const bandwidth = 100 + centre * 0.1;
    const radius = Math.exp((-Math.PI * bandwidth) / rate);
    for (let n = 1; n <= CEPSTRA; n++) {
      out[n - 1] += 2 * radius ** n * Math.cos((2 * Math.PI * n * centre) / rate);
    }
  }
}

/** The index-weighted cepstrum of the linear predictor that fits `r`, an autocorrelation. */
function predictorCepstrum(r: Float64Array, out: Float32Array, at: number): void {
  const order = r.length - 1;
  const a = new Float64Array(order + 1);
  const before = new Float64Array(order + 1);
  // The floor keeps a nearly pure tone from an unstable fit
  let error = r[0] * (1 + 1e-6);
  for (let i = 1; i <= order; i++) {
    let k = r[i];
    for (let j = 1; j < i; j++) k -= a[j] * r[i - j];
    k /= error;
    before.set(a);
    a[i] = k;
    for (let j = 1; j < i; j++) a[j] = before[j] - k * before[i - j];
    error *= 1 - k * k;
  }
  const c = new Float64Array(CEPSTRA + 1);
  for (let n = 1; n <= CEPSTRA; n++) {
    let value = n <= order ? a[n] : 0;
    for (let k = Math.max(1, n - order); k < n; k++) value += (k / n) * c[k] * a[n - k];
    c[n] = value;
    out[at + n - 1] = n * value;
  }
}

function distance(a: Float32Array, at: number, b: Float32Array): number {
  let sum = 0;
  for (let n = 0; n < CEPSTRA; n++) sum += (a[at + n] - b[n]) ** 2;
  return sum / CEPSTRA;
}

function smoothed(values: Float32Array): Float32Array {
  const sigma = SMOOTHING * FRAME_RATE;
  const half = Math.ceil(sigma * 3);
  const taps = Array.from({ length: half * 2 + 1 }, (_, k) =>
    Math.exp(-((k - half) ** 2) / (2 * sigma * sigma)),
  );
  const sum = taps.reduce((a, b) => a + b, 0);
  return values.map((_, f) => {
    let value = 0;
    for (let k = -half; k <= half; k++) value += taps[k + half] * (values[f + k] ?? 0);
    return value / sum;
  });
}

/** The vowels `samples` (one channel, -1..1) speak. Music under the voice is heard as voice. */
export function analyzeSpeech(samples: Float32Array, sampleRate: number): SpeechTrack {
  const factor = Math.max(1, Math.round(sampleRate / ANALYSIS_RATE));
  const rate = sampleRate / factor;
  const sound = decimate(samples, factor);
  const frames = Math.ceil((sound.length / rate) * FRAME_RATE) + 1;
  const size = Math.round(WINDOW_SECONDS * rate);
  const window = Float32Array.from(
    { length: size },
    (_, k) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (k + 0.5)) / size),
  );
  const power = new Float32Array(frames);
  const voiced = new Float32Array(frames);
  const cepstra = new Float32Array(frames * CEPSTRA);
  const order = 2 + Math.round(rate / 1000);
  const r = new Float64Array(order + 1);
  const cut = new Float32Array(size);
  for (let f = 0; f < frames; f++) {
    const first = Math.round((f / FRAME_RATE) * rate - size / 2);
    let energy = 0;
    let alike = 0;
    for (let k = 0; k < size; k++) {
      const here = sound[first + k] ?? 0;
      const last = sound[first + k - 1] ?? 0;
      energy += here * here;
      alike += here * last;
      cut[k] = (here - PRE_EMPHASIS * last) * window[k];
    }
    power[f] = energy / size;
    if (energy === 0) continue;
    voiced[f] = smoothstep(HISS, VOICED, alike / energy);
    for (let lag = 0; lag <= order; lag++) {
      let value = 0;
      for (let k = lag; k < size; k++) value += cut[k] * cut[k - lag];
      r[lag] = value;
    }
    if (r[0] > 0) predictorCepstrum(r, cepstra, f * CEPSTRA);
  }

  const loudest = 10 * Math.log10(power.reduce((a, b) => Math.max(a, b), 0));
  const open = new Float32Array(frames);
  if (loudest > SILENT_DB) {
    for (let f = 0; f < frames; f++) {
      const db = 10 * Math.log10(power[f]) - loudest;
      open[f] = voiced[f] * smoothstep(SHUT_DB, OPEN_DB, db);
    }
  }

  // The speaker's vocal tract: the scale at which what is said comes nearest to vowels
  let said: Float32Array[] = [];
  let nearest = Infinity;
  for (const scale of TRACT_SCALES) {
    const candidates = FORMANTS.map(({ hz }) => vowelCepstrum(hz, scale, rate));
    let total = 0;
    for (let f = 0; f < frames; f++) {
      if (open[f] === 0) continue;
      total += open[f] * Math.min(...candidates.map((c) => distance(cepstra, f * CEPSTRA, c)));
    }
    if (total < nearest) {
      nearest = total;
      said = candidates;
    }
  }

  const weights = VOWELS.map(() => new Float32Array(frames));
  for (let f = 0; f < frames; f++) {
    if (open[f] === 0) continue;
    const distances = said.map((c) => distance(cepstra, f * CEPSTRA, c));
    const least = Math.min(...distances);
    const shares = distances.map((d) => Math.exp(-SHARPNESS * (d - least)));
    const sum = shares.reduce((a, b) => a + b, 0);
    shares.forEach((share, k) => {
      weights[VOWELS.indexOf(FORMANTS[k].vowel)][f] += (open[f] * share) / sum;
    });
  }
  const [a, i, u, e, o] = weights.map(smoothed);
  return { rate: FRAME_RATE, weights: { a, i, u, e, o } };
}

const NO_REGIONS: ReadonlySet<FacialRegion> = new Set();

/**
 * A voice on a face rig, `ctrls` naming the ctrl of each vowel. It lies over the mouth the face
 * already holds (the resting emotion's, or a face track's, which adds before it): that gives way
 * as far as the voice opens the mouth, and has it back in the silences. So it keys no region.
 */
export function speechSampler(
  track: SpeechTrack,
  ctrls: Readonly<Record<Vowel, string>>,
  rig: Pick<FacialRig, 'ctrlIndex' | 'ctrlRegion'>,
): FacialSampler {
  const drives = VOWELS.flatMap((vowel) => {
    const ctrl = rig.ctrlIndex.get(ctrls[vowel]);
    return ctrl === undefined ? [] : [{ ctrl, values: track.weights[vowel], weight: 0 }];
  });
  const mouth = rig.ctrlRegion.flatMap((region, c) => (region === 'mouth' ? [c] : []));
  return {
    regions: NO_REGIONS,
    pausesBlink: false,
    add(time, out) {
      const frame = Math.max(time * track.rate, 0);
      const f = Math.floor(frame);
      let open = 0;
      for (const drive of drives) {
        const from = drive.values[f] ?? 0;
        drive.weight = from + ((drive.values[f + 1] ?? 0) - from) * (frame - f);
        open += drive.weight;
      }
      for (const c of mouth) out[c] *= 1 - clamp01(open);
      for (const { ctrl, weight } of drives) out[ctrl] += weight;
    },
  };
}
