import { Physics } from '@physics';
import type { AirFlowField } from '@ecs/components/physics/AirFlowComponent';
import type { DealtAction, HeldAction } from '@ecs/components/physics/WorldActionsComponent';
import type { Air } from '../air/air';
import { kickPush, type MediumForce } from '../air/forces';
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
 * The pushes the air takes for what the scene's casts and moves dealt it (WorldActionsComponent,
 * world units): a push as it is, a blast outward from its axis, a kick as the momentum its
 * velocity takes at `density` kg/m³. A blade's sweep through what it hits is not the air's.
 */
export function pushesOf(
  dealt: readonly DealtAction[],
  placement: WorldPlacement,
  density: number,
): Push[] {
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
        pushes.push(kickPush(metresOf(action.shape, placement), action.velocity, density));
        break;
      case 'sweep':
        break;
    }
  }
  return pushes;
}

/** The forces the scene's casts hold on the air (WorldActionsComponent) in the air's metres. */
export function forcesOf(held: readonly HeldAction[], placement: WorldPlacement): MediumForce[] {
  return held.map((action): MediumForce => {
    const shape = metresOf(action.shape, placement);
    switch (action.kind) {
      case 'draw':
        return {
          kind: 'attract',
          center: shape.base,
          radius: shape.radius,
          height: shape.height,
          speed: action.speed,
        };
      case 'accelerate':
        return { kind: 'accelerate', shape, acceleration: [...action.acceleration] };
      case 'damp':
        return { kind: 'damp', shape, rate: action.rate };
    }
  });
}
