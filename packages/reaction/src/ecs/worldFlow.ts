import { Physics } from '@physics';
import type { AirFlowField } from '@ecs/components/physics/AirFlowComponent';
import type { DealtAction } from '@ecs/components/physics/WorldActionsComponent';
import type { Air } from '../air/air';
import type { MediumForce } from '../air/forces';
import type { Push } from '../air/momentum';
import type { Vec3 } from '../core/geometry';

/** Where the reaction world's metres lie in the scene: `unit` world units a metre, from `offset`. */
export interface WorldPlacement {
  unit: number;
  offset: Vec3;
}

/** The air as the rest of the scene reads its flow (AirFlowComponent). Its arrays are the air's own. */
export function airFlowOf(air: Air, placement: WorldPlacement): AirFlowField {
  const { unit, offset } = placement;
  return {
    unit,
    origin: [
      offset[0] + air.origin[0] * unit,
      offset[1] + air.origin[1] * unit,
      offset[2] + air.origin[2] * unit,
    ],
    cellSize: air.cellSize,
    nx: air.nx,
    ny: air.ny,
    nz: air.nz,
    u: air.u,
    v: air.v,
    w: air.w,
    density: air.density,
    wind: air.wind,
    ambientDensity: air.reservoir.mass / air.reservoir.volume,
  };
}

function metresOf<S extends Physics.Volume.Shape>(shape: S, placement: WorldPlacement): S {
  return Physics.Volume.rescale(shape, placement.offset, placement.unit) as S;
}

/**
 * The pushes the air takes for what the scene's casts and moves dealt it by their momentum
 * (WorldActionsComponent, world units): a push as it is, a blast outward from its axis. A body
 * force (a kick) is not the air's: a force all but uniform over a body of still air is
 * held by the pressure it raises, and what of it would move the air is its edges — a ring of
 * air turning over at the rim of a kick, a jet where the grid holds only part of it — not
 * what the force means. It reaches the props in its area (PropActionSystem). A blade's sweep
 * through what it hits is not the air's either.
 */
export function pushesOf(dealt: readonly DealtAction[], placement: WorldPlacement): Push[] {
  const pushes: Push[] = [];
  for (const action of dealt) {
    switch (action.kind) {
      case 'push':
        pushes.push({
          shape: metresOf(action.shape, placement),
          impulse: [action.impulse[0], action.impulse[1], action.impulse[2]],
        });
        break;
      case 'blast':
        pushes.push({ shape: metresOf(action.shape, placement), outward: action.impulse });
        break;
      case 'kick':
      case 'sweep':
      case 'vortex':
      case 'airWave':
        break;
    }
  }
  return pushes;
}

/** A force field laid in the scene (ForceFieldComponent), its region in world units. */
export interface SceneForceField {
  shape: Physics.Volume.Shape;
  damping: number;
}

/**
 * The forces the scene's force fields put on the air, in the air's metres: the damping of its
 * motion within each. A field's acceleration is not the air's, as a kick is not (pushesOf).
 */
export function forcesOf(
  fields: readonly SceneForceField[],
  placement: WorldPlacement,
): MediumForce[] {
  const forces: MediumForce[] = [];
  for (const field of fields) {
    if (field.damping > 0) {
      forces.push({ kind: 'damp', shape: metresOf(field.shape, placement), rate: field.damping });
    }
  }
  return forces;
}
