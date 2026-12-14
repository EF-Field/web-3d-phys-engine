/**
 * What a wave running out from a point over the ground runs through, and how its front spreads.
 * Its pulse is `width` m wide along its way. It moves the medium to a depth over the ground: a
 * wave through the ground reaches about its own width down (a surface wave); one through the air
 * flows out in a layer `deepens` times as deep as it has run (a wall jet, thickening as it goes).
 */
export interface Law {
  // kg/m³
  density: number;
  // m
  width: number;
  // m: over how far the medium's damping takes all but 1/e of what the wave carries
  attenuation: number;
  deepens?: number;
}

// m: how deep the wave moves its medium `r` m out
function depthAt(law: Law, r: number): number {
  return law.deepens === undefined ? law.width : law.deepens * r;
}

/**
 * m/s the medium moves at in a wave `distance` m out from a point that gave it `energy` J: the
 * pulse a ring `width` wide and as deep as the law has it there, its energy spread along the
 * ring and damped away over `attenuation`, ½·ρ·u²·2πr·depth·width = E·e^(−r/attenuation). A
 * surface wave falls as 1/√r, a wall jet as 1/r. Within its own width of where it set off the
 * ring is not yet a ring: there it holds the speed it has at that width.
 */
export function speedAt(energy: number, distance: number, law: Law): number {
  if (!(energy > 0)) return 0;
  const { density, width, attenuation } = law;
  const r = Math.max(distance, width);
  return Math.sqrt(
    (energy * Math.exp(-r / attenuation)) / (Math.PI * density * r * depthAt(law, r) * width),
  );
}

/** m: how deep the wave moves its medium where its front is `distance` m out. */
export function depth(law: Law, distance: number): number {
  return depthAt(law, Math.max(distance, law.width));
}

/**
 * m: how far a wave of `energy` J runs before its medium moves slower than `still` m/s
 * (speedAt), none if it never moves that fast.
 */
export function reach(energy: number, still: number, law: Law): number {
  if (!(speedAt(energy, 0, law) > still)) return 0;
  let low = law.width;
  let high = 2 * low;
  while (speedAt(energy, high, law) > still) high *= 2;
  for (let i = 0; i < 60; i++) {
    const mid = (low + high) / 2;
    if (speedAt(energy, mid, law) > still) low = mid;
    else high = mid;
  }
  return high;
}
