import type { Physics } from '@physics';
import { quat, vec3 } from 'gl-matrix';
import type { Vec3 } from '../../types/types';

/**
 * Props of a pile gathered into one clump: a ball as big as their loose volume, the volume they
 * would take up lying in a heap, so a clump and the heap it falls into hold the same leaves in the
 * same room. Its members sit in shells by when they came, the last outermost, each posed in the
 * ball's frame; the ball moves as one body in the world. PropPile keeps the members, the world
 * system the body.
 */
export class PropCluster {
  readonly members: number[] = [];
  // World units³: the loose volume of the members
  volume = 0;
  // The members' mass together
  mass = 0;
  // The ball's pose and velocity, as the world last moved it
  readonly position = vec3.create();
  readonly rotation = quat.create();
  readonly velocity = vec3.create();
  // The height of the ground under it
  floor: number;
  // Pile seconds until which a gather is still bringing props in
  gathering = 0;
  // The converging force fields that reach it this step, world units
  readonly pulls: Physics.Field.Source[] = [];
  // The well of the force fields it lies over this step, if it does: what the fields have
  // brought to rest there. The well stops what runs into it, which goes into this cluster
  anchor: Vec3 | undefined = undefined;
  // The force fields' acceleration where its ball last lay, world units a second², and the one
  // they last moved it by, worked out where the step gives it (PropWorld.lead)
  readonly held = vec3.create();
  readonly forced = vec3.create();
  // Members making their way to their slots in its frame (PropPile.seat)
  readonly moving: number[] = [];
  // The ball's pose its members were last posed at
  readonly posedAt = vec3.create();
  readonly posedRotation = quat.create();
  alive = true;

  constructor(position: Vec3, floor: number) {
    vec3.set(this.position, position[0], position[1], position[2]);
    this.floor = floor;
  }

  /** The radius of a ball of its volume. */
  get radius(): number {
    return radiusOf(this.volume);
  }

  /** How far a member at the ball's surface has moved since the members were last posed. */
  get drift(): number {
    // Two rotations as good as equal have a dot product that rounds to above one, where the
    // angle between them (quat.getAngle) is no number
    const dot = Math.min(1, Math.abs(quat.dot(this.rotation, this.posedRotation)));
    const turned = 2 * Math.acos(dot);
    return vec3.distance(this.position, this.posedAt) + turned * this.radius;
  }
}

/** The radius of a ball of `volume`. */
export function radiusOf(volume: number): number {
  return Math.cbrt((3 * volume) / (4 * Math.PI));
}

/**
 * How wide the cells of a grid are for balls that touch, their surfaces less than `touch` apart,
 * to have their centres in neighbouring cells of it, whatever two they are.
 */
export function touchCell(balls: readonly { radius: number }[], touch: number): number {
  let widest = 0;
  for (const { radius } of balls) widest = Math.max(widest, radius);
  return 2 * widest + touch || 1;
}
