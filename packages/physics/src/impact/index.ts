import type { Vec3 } from '../vec';

// A striker meeting a body it may break: one perfectly inelastic blow up to the impulse the body
// holds together under, and past it the striker going on into the loose pieces. SI units.

/** What a blow passes on. */
export interface Blow {
  // N·s the body gets, were it to hold together
  impulse: number;
  // kg of what strikes; Infinity for what acts on every part of the body at once and is slowed by
  // none of it (a force that gives each its velocity)
  striker: number;
}

/** A striker of `striker` kg meeting a body of `body` kg at `speed` m/s, the two moving on as one. */
export function blow(striker: number, body: number, speed: number): Blow {
  if (!(striker > 0) || !(body > 0)) return { impulse: 0, striker };
  const reduced = striker === Infinity ? body : (striker * body) / (striker + body);
  return { impulse: reduced * Math.max(0, speed), striker };
}

/**
 * The rush of air about a blast meeting a body of `body` kg whose outline toward the blast's axis
 * is `area` m², `distance` metres from it: the air in the wedge between the two, of `density`
 * kg/m³ and going outward at `speed` m/s, stops at it.
 */
export function gust(
  area: number,
  distance: number,
  density: number,
  speed: number,
  body: number,
): Blow {
  return blow(0.5 * density * area * distance, body, speed);
}

/** The pieces of a body as a blow finds them: their centers (metres, xyz each) and masses (kg). */
export interface Pieces {
  count: number;
  centers: ArrayLike<number>;
  masses: ArrayLike<number>;
}

// How much of the way a piece bursts is its own chance, against straight out from the middle
const CHANCE = 0.25;
// Of what bursts down, the part the ground under a standing body throws back up
const RETURNED = 0.6;
// A body thinner than this share of its longest way counts as that
const THINNEST = 0.15;
// How fast the pieces at the middle burst, against those farthest from it
const INNERMOST = 0.1;
// How much faster or slower than its place has it a piece may burst
const UNEVEN = 0.6;

/**
 * The velocities (m/s, xyz a piece, into `out`) a blow along the unit `direction`, landing at
 * `point`, leaves the pieces with of a standing body that holds together up to `threshold` N·s.
 * The impulse up to there goes into the ground, as that of a blow the body stands does. What is
 * left of the blow finds the pieces loose: the striker carries along those it lands among, a jet,
 * as one inelastic meeting with their mass, a piece counting in full where it lands and a quarter
 * `reach` metres off. A striker that acts on every part at once gives them all the rest.
 *
 * On top of it the body blows up from within: `energy` J a kilogram, let go in it, and `apart` (0
 * to 1) of the energy the meeting lost. The pieces go out from the body's middle every way
 * alike, however long and thin it is, and the faster the farther out they lie, as what is blown up
 * evenly from within does (Gurney), so the outline grows before it dissolves. Level it carries no momentum, and what goes down the ground
 * throws back up. `random`: uniform on [0, 1).
 */
export function scatter(
  out: Float32Array,
  pieces: Pieces,
  {
    blow: { impulse, striker },
    threshold,
    apart,
    energy: held,
    point,
    direction,
    reach,
  }: {
    blow: Blow;
    threshold: number;
    apart: number;
    energy: number;
    point: Vec3;
    direction: Vec3;
    reach: number;
  },
  random: () => number,
): void {
  const { count, centers, masses } = pieces;
  const everywhere = striker === Infinity;
  const from: Vec3 = [0, 0, 0];
  let mass = 0;
  for (let i = 0; i < count; i++) {
    mass += masses[i];
    for (let k = 0; k < 3; k++) from[k] += masses[i] * centers[3 * i + k];
  }
  if (!(mass > 0)) return;
  for (let k = 0; k < 3; k++) from[k] /= mass;
  // How far the body reaches along each axis: through what is thin of it the burst finds its way
  // out as soon as through what is long, and so goes every way alike
  const reaches: Vec3 = [0, 0, 0];
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 3; k++) reaches[k] += masses[i] * (centers[3 * i + k] - from[k]) ** 2;
  }
  const longest = Math.sqrt(Math.max(...reaches));
  for (let k = 0; k < 3; k++) reaches[k] = Math.max(Math.sqrt(reaches[k]), THINNEST * longest);
  if (longest === 0) reaches.fill(1);
  let farthest = 0;
  for (let i = 0; i < count; i++) {
    const dx = (centers[3 * i] - from[0]) / reaches[0];
    const dy = (centers[3 * i + 1] - from[1]) / reaches[1];
    const dz = (centers[3 * i + 2] - from[2]) / reaches[2];
    farthest = Math.max(farthest, Math.sqrt(dx * dx + dy * dy + dz * dz));
  }

  const near = new Float32Array(count);
  const chance = () => CHANCE * (2 * random() - 1);
  let met = 0;
  let px = 0;
  let pz = 0;
  for (let i = 0; i < count; i++) {
    const at = 3 * i;
    const sx = centers[at] - point[0];
    const sy = centers[at + 1] - point[1];
    const sz = centers[at + 2] - point[2];
    near[i] = 1 / (1 + (sx * sx + sy * sy + sz * sz) / (reach * reach)) ** 2;
    met += masses[i] * (everywhere ? 1 : near[i]);

    const dx = (centers[at] - from[0]) / reaches[0];
    const dy = (centers[at + 1] - from[1]) / reaches[1];
    const dz = (centers[at + 2] - from[2]) / reaches[2];
    const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const away = distance > 0 ? 1 / distance : 0;
    const y = dy * away + chance();
    const outward = farthest > 0 ? distance / farthest : 0;
    const speed = (INNERMOST + (1 - INNERMOST) * outward) * (1 + UNEVEN * (2 * random() - 1));
    out[at] = (dx * away + chance()) * speed;
    out[at + 1] = (y < 0 ? -RETURNED * y : y) * speed;
    out[at + 2] = (dz * away + chance()) * speed;
    px += masses[i] * out[at];
    pz += masses[i] * out[at + 2];
  }
  px /= mass;
  pz /= mass;
  let spread = 0;
  for (let i = 0; i < count; i++) {
    const at = 3 * i;
    out[at] -= px;
    out[at + 2] -= pz;
    spread += 0.5 * masses[i] * (out[at] ** 2 + out[at + 1] ** 2 + out[at + 2] ** 2);
  }
  // How fast the striker still is once the body has given way
  const closing = Math.max(0, impulse - threshold) * (1 / mass + (everywhere ? 0 : 1 / striker));
  const reduced = everywhere ? met : (striker * met) / (striker + met);
  const carried = met > 0 ? (reduced * closing) / met : 0;
  const energy = mass * held + (everywhere ? 0 : apart * 0.5 * reduced * closing ** 2);
  const scale = spread > 0 ? Math.sqrt(energy / spread) : 0;
  for (let i = 0; i < count; i++) {
    const at = 3 * i;
    const speed = carried * (everywhere ? 1 : near[i]);
    out[at] = out[at] * scale + direction[0] * speed;
    out[at + 1] = out[at + 1] * scale + direction[1] * speed;
    out[at + 2] = out[at + 2] * scale + direction[2] * speed;
  }
}
