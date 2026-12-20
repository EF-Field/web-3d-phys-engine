import type { FacialRig, FacialSampler } from './facial';

/** The mouth a lip source speaks with, alone on the face. */
export interface FacialLips {
  // The ctrl weights of the lips by themselves
  weights: Float32Array;
  // How far they take the mouth from what else holds it, 0..1
  share: number;
}

export function createFacialLips(): FacialLips {
  return { weights: new Float32Array(0), share: 0 };
}

/**
 * Works out in `lips` the mouth `sampler` has at `time`. A lip source that keys the mouth has it
 * whole; one that lies over the mouth (a voice) has as much of it as its own ctrls come to.
 */
export function layFacialLips(
  rig: Pick<FacialRig, 'ctrlRegion'>,
  sampler: FacialSampler,
  time: number,
  lips: FacialLips,
): FacialLips {
  if (lips.weights.length !== rig.ctrlRegion.length) {
    lips.weights = new Float32Array(rig.ctrlRegion.length);
  }
  const { weights } = lips;
  weights.fill(0);
  sampler.add(time, weights);
  lips.share = 1;
  if (sampler.regions.has('mouth')) return lips;
  let open = 0;
  for (let c = 0; c < weights.length; c++) if (rig.ctrlRegion[c] === 'mouth') open += weights[c];
  lips.share = Math.min(Math.max(open, 0), 1);
  if (lips.share > 0) for (let c = 0; c < weights.length; c++) weights[c] /= lips.share;
  return lips;
}
