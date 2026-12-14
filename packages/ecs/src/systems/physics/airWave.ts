import { Physics } from '@physics';
import type { AirWaveComponent } from '../../components/physics/AirWaveComponent';

/**
 * Where the blade's crescent, swept from where it is along unit `direction`, first meets the
 * ground within `distance` (metres): the point it touches, the ground's normal there and how far
 * it went. Its collider's shape cast (CollisionWorldSystem.castTube).
 */
export type TubeCast = (
  direction: Physics.Vec3,
  distance: number,
) => { point: ArrayLike<number>; normal: ArrayLike<number>; distance: number } | undefined;

/** An air blade meeting the ground: where (metres), and the J it had left, which it gives it. */
export interface AirWaveImpact {
  point: ArrayLike<number>;
  energy: number;
}

/** What an air blade's step did besides moving it. */
export interface AirWaveStep {
  // Metres it moved
  moved: Physics.Vec3;
  impact: AirWaveImpact | undefined;
}

/**
 * Steps an air blade through air moving at `flow` (m/s) for `dt`: the air's drag on it (exact
 * over the step) slows it, its energy going as its speed squared, and what the air took is
 * `shed`. If its crescent meets the ground on its way (`ground`, metres) it stops there and
 * gives the ground all it has left.
 */
export function stepAirWave(
  wave: AirWaveComponent,
  flow: Physics.Vec3,
  dt: number,
  ground: TubeCast,
): AirWaveStep {
  const v = wave.velocity;
  const relative: Physics.Vec3 = [v[0] - flow[0], v[1] - flow[1], v[2] - flow[2]];
  const through = Math.hypot(...relative);
  const rate = Physics.Fluid.dragRate(Physics.const.AIR_DENSITY, wave.dragArea, wave.mass);
  const kept = Physics.Fluid.dragKept(rate, through, dt);
  // How far it went through the air over the step (∫ v_rel dt of the exact solution), and with it
  const along = rate * through > 0 ? Math.log(1 + rate * through * dt) / (rate * through) : dt;
  const moved: Physics.Vec3 = [0, 0, 0];
  const velocity: Physics.Vec3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    moved[k] = flow[k] * dt + relative[k] * along;
    velocity[k] = flow[k] + relative[k] * kept;
    wave.shed[k] = wave.mass * (v[k] - velocity[k]);
  }
  const before = Math.hypot(...v);
  const after = Math.hypot(...velocity);
  wave.energy *= before > 0 ? (after / before) ** 2 : 0;
  wave.velocity = velocity;
  const impact = meetGround(wave, moved, ground);
  wave.moved = [moved[0], moved[1], moved[2]];
  return { moved, impact };
}

/** Takes `energy` J off an air blade, the speed it keeps going as what energy it keeps. */
export function spendAirWave(wave: AirWaveComponent, energy: number): void {
  const left = Math.max(0, wave.energy - energy);
  const scale = wave.energy > 0 ? Math.sqrt(left / wave.energy) : 0;
  for (let k = 0; k < 3; k++) wave.velocity[k] *= scale;
  wave.energy = left;
}

/** Whether an air blade has too little energy left to hold together. */
export function airWaveSpent(wave: AirWaveComponent): boolean {
  return !(wave.energy > wave.endEnergy);
}

// Where the crescent meets the ground over the step: it goes as far as that and gives the
// ground what it has left there
function meetGround(
  wave: AirWaveComponent,
  moved: Physics.Vec3,
  ground: TubeCast,
): AirWaveImpact | undefined {
  const distance = Math.hypot(...moved);
  if (!(distance > 0)) return undefined;
  const direction: Physics.Vec3 = [moved[0] / distance, moved[1] / distance, moved[2] / distance];
  const hit = ground(direction, distance);
  if (!hit) return undefined;
  const travelled = Math.max(0, hit.distance);
  for (let k = 0; k < 3; k++) moved[k] = direction[k] * travelled;
  const energy = wave.energy;
  wave.energy = 0;
  return { point: hit.point, energy };
}

/**
 * The capsules of an air blade's crescent, metres about `anchor`: each segment of its arc as
 * thick as the mean reach of its ends. What its air lies in, and what it hits.
 */
export function airWaveTube(
  wave: { arc: ArrayLike<number>; radii: ArrayLike<number> },
  anchor: ArrayLike<number>,
): Physics.Volume.Capsule[] {
  const { arc, radii } = wave;
  const tube: Physics.Volume.Capsule[] = [];
  for (let i = 3, n = 1; i + 2 < arc.length; i += 3, n++) {
    tube.push({
      kind: 'capsule',
      from: [anchor[0] + arc[i - 3], anchor[1] + arc[i - 2], anchor[2] + arc[i - 1]],
      to: [anchor[0] + arc[i], anchor[1] + arc[i + 1], anchor[2] + arc[i + 2]],
      radius: 0.5 * (radii[n - 1] + radii[n]),
    });
  }
  return tube;
}

/**
 * Whether `point` lies in what an air blade anchored at `anchor` swept over its last step: its
 * crescent there, or where it stood on its way (`moved` back from it), each as far from the
 * last as half its thickest reach.
 */
export function inAirWave(
  wave: { arc: ArrayLike<number>; radii: ArrayLike<number>; moved: ArrayLike<number> },
  anchor: ArrayLike<number>,
  point: ArrayLike<number>,
): boolean {
  const { moved, radii } = wave;
  let reach = 0;
  for (let i = 0; i < radii.length; i++) reach = Math.max(reach, radii[i]);
  const distance = Math.hypot(moved[0], moved[1], moved[2]);
  const steps = reach > 0 ? Math.ceil(distance / (0.5 * reach)) : 0;
  const at: Physics.Vec3 = [0, 0, 0];
  for (let s = 0; s <= steps; s++) {
    const back = steps > 0 ? s / steps : 0;
    for (let k = 0; k < 3; k++) at[k] = anchor[k] - moved[k] * back;
    for (const capsule of airWaveTube(wave, at)) {
      if (Physics.Volume.contains(capsule, point)) return true;
    }
  }
  return false;
}
