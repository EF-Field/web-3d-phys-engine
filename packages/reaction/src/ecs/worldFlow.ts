import type { MotionImpulse } from '@ecs/components/combat/MotionImpulsesComponent';
import type { AirFlowField } from '@ecs/components/physics/AirFlowComponent';
import type { Air } from '../air/air';
import type { Push } from '../air/momentum';
import type { Vec3 } from '../core/geometry';

/** Where the reaction world's metres lie in the scene: `unit` world units a metre, from `offset`. */
export interface WorldPlacement {
  unit: number;
  offset: Vec3;
}

// The boxes a ring's outward impulse is given through, around its center
const RING_PARTS = 8;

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

/**
 * The pushes the air takes for the momentum the scene's moves gave (MotionImpulse, world
 * units): a box as it is, a ring as boxes around its center, each pushed outward.
 */
export function pushesOf(records: readonly MotionImpulse[], placement: WorldPlacement): Push[] {
  const { unit, offset } = placement;
  const metres = (point: ArrayLike<number>): Vec3 => [
    (point[0] - offset[0]) / unit,
    (point[1] - offset[1]) / unit,
    (point[2] - offset[2]) / unit,
  ];
  const pushes: Push[] = [];
  for (const record of records) {
    if (record.shape === 'box') {
      pushes.push({
        box: {
          center: metres(record.center),
          size: [record.size[0] / unit, record.size[1] / unit, record.size[2] / unit],
        },
        impulse: [record.impulse[0], record.impulse[1], record.impulse[2]],
      });
      continue;
    }
    const center = metres(record.center);
    const radius = record.radius / unit;
    const height = record.height / unit;
    for (let k = 0; k < RING_PARTS; k++) {
      const angle = (2 * Math.PI * (k + 0.5)) / RING_PARTS;
      const x = Math.cos(angle);
      const z = Math.sin(angle);
      pushes.push({
        box: {
          center: [
            center[0] + 0.5 * radius * x,
            center[1] + 0.5 * height,
            center[2] + 0.5 * radius * z,
          ],
          size: [radius, height, radius],
        },
        impulse: [(record.impulse * x) / RING_PARTS, 0, (record.impulse * z) / RING_PARTS],
      });
    }
  }
  return pushes;
}
