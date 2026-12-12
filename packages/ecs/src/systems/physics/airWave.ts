import { Physics } from '@physics';
import { vec3 } from 'gl-matrix';
import type { AirWaveComponent } from '../../components/physics/AirWaveComponent';

/** Where a ray from `origin` along unit `direction` first meets the ground within `distance`. */
export type GroundCast = (
  origin: Physics.Vec3,
  direction: Physics.Vec3,
  distance: number,
) => { point: ArrayLike<number>; normal: ArrayLike<number>; distance: number } | undefined;

/** An air wave meeting the ground: where (metres), and the J of its motion the meeting took. */
export interface AirWaveImpact {
  point: ArrayLike<number>;
  energy: number;
}

/** What an air wave's step did besides moving it. */
export interface AirWaveStep {
  // Metres it moved
  moved: Physics.Vec3;
  // Seconds it has left at its speed through the air now
  seconds: number;
  impact: AirWaveImpact | undefined;
}

/**
 * Steps an air wave anchored at `anchor` (metres) through air moving at `flow` (m/s) for `dt`:
 * the line puff law slows and widens it and writes what the air took (`shed`); if the tube's
 * path meets the ground (`ground`, metres) it stops there and turns back at its restitution, the
 * energy that took going to the ground at the meeting point.
 */
export function stepAirWave(
  wave: AirWaveComponent,
  anchor: ArrayLike<number>,
  flow: Physics.Vec3,
  dt: number,
  ground: GroundCast,
): AirWaveStep {
  const velocity = vec3.clone(wave.velocity);
  const moved = vec3.create();
  const { radius } = Physics.Fluid.Puff.step(velocity, moved, wave.radius, flow, dt);
  for (let k = 0; k < 3; k++) wave.shed[k] = wave.mass * (wave.velocity[k] - velocity[k]);
  wave.radius = radius;
  const impact = meetGround(wave, anchor, velocity, moved, ground);
  wave.velocity = [velocity[0], velocity[1], velocity[2]];
  const through = Math.hypot(velocity[0] - flow[0], velocity[1] - flow[1], velocity[2] - flow[2]);
  return {
    moved: [moved[0], moved[1], moved[2]],
    seconds: Physics.Fluid.Puff.reach(wave.radius, through, wave.endSpeed).seconds,
    impact,
  };
}

// The first point of the arc whose tube meets the ground over the step: the wave goes only as far
// as that and turns back off it
function meetGround(
  wave: AirWaveComponent,
  anchor: ArrayLike<number>,
  velocity: vec3,
  moved: vec3,
  ground: GroundCast,
): AirWaveImpact | undefined {
  const distance = vec3.length(moved);
  if (!(distance > 0)) return undefined;
  const direction: Physics.Vec3 = [moved[0] / distance, moved[1] / distance, moved[2] / distance];
  let first: ReturnType<GroundCast>;
  const { arc } = wave;
  for (let i = 0; i + 2 < arc.length; i += 3) {
    const hit = ground(
      [anchor[0] + arc[i], anchor[1] + arc[i + 1], anchor[2] + arc[i + 2]],
      direction,
      distance + wave.radius,
    );
    if (hit && (!first || hit.distance < first.distance)) first = hit;
  }
  if (!first) return undefined;
  const energy = Physics.Fluid.Puff.rebound(velocity, first.normal, wave.mass, wave.restitution);
  if (!(energy > 0)) return undefined;
  // The tube's surface rests on the ground: it goes no further along the step than that
  vec3.scale(moved, direction, Math.max(0, first.distance - wave.radius));
  wave.bounced++;
  return { point: first.point, energy };
}

/**
 * The air velocity (m/s) at `point` (metres) if it lies within an air wave anchored at `anchor`:
 * its tube's air moves at its velocity throughout, which carries its momentum exactly
 * (M = ρπr²L). Undefined outside it.
 */
export function airWaveAt(
  wave: { arc: ArrayLike<number>; radius: number; velocity: ArrayLike<number> },
  anchor: ArrayLike<number>,
  point: ArrayLike<number>,
): ArrayLike<number> | undefined {
  const { arc, radius } = wave;
  const p: Physics.Vec3 = [point[0] - anchor[0], point[1] - anchor[1], point[2] - anchor[2]];
  for (let i = 3; i + 2 < arc.length; i += 3) {
    const tube: Physics.Volume.Shape = {
      kind: 'capsule',
      from: [arc[i - 3], arc[i - 2], arc[i - 1]],
      to: [arc[i], arc[i + 1], arc[i + 2]],
      radius,
    };
    if (Physics.Volume.contains(tube, p)) return wave.velocity;
  }
  return undefined;
}

/** The capsules of an air wave's tube, metres: what the air takes its `shed` within. */
export function airWaveTube(
  wave: { arc: ArrayLike<number>; radius: number },
  anchor: ArrayLike<number>,
): Physics.Volume.Capsule[] {
  const { arc, radius } = wave;
  const tube: Physics.Volume.Capsule[] = [];
  for (let i = 3; i + 2 < arc.length; i += 3) {
    tube.push({
      kind: 'capsule',
      from: [anchor[0] + arc[i - 3], anchor[1] + arc[i - 2], anchor[2] + arc[i - 1]],
      to: [anchor[0] + arc[i], anchor[1] + arc[i + 1], anchor[2] + arc[i + 2]],
      radius,
    });
  }
  return tube;
}
