import type { MotionImpulse } from '@ecs/components/combat/MotionImpulsesComponent';
import type {
  WorldForceShape,
  WorldKick,
  WorldMediumForce,
} from '@ecs/components/physics/MediumForcesComponent';
import type { AirFlowField } from '@ecs/components/physics/AirFlowComponent';
import type { Air } from '../air/air';
import { type ForceShape, kickPush, type MediumForce } from '../air/forces';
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

function metresOf(placement: WorldPlacement): (point: ArrayLike<number>) => Vec3 {
  const { unit, offset } = placement;
  return (point) => [
    (point[0] - offset[0]) / unit,
    (point[1] - offset[1]) / unit,
    (point[2] - offset[2]) / unit,
  ];
}

function shapeOf(shape: WorldForceShape, placement: WorldPlacement): ForceShape {
  const metres = metresOf(placement);
  const { unit } = placement;
  if (shape.kind === 'sphere') {
    return { kind: 'sphere', center: metres(shape.center), radius: shape.radius / unit };
  }
  return {
    kind: 'column',
    base: metres(shape.base),
    radius: shape.radius / unit,
    height: shape.height / unit,
  };
}

/** The forces the scene puts on the medium (MediumForcesComponent) in the air's metres. */
export function forcesOf(
  forces: readonly WorldMediumForce[],
  placement: WorldPlacement,
): MediumForce[] {
  const metres = metresOf(placement);
  return forces.map((force): MediumForce => {
    switch (force.kind) {
      case 'attract':
        return {
          kind: 'attract',
          center: metres(force.center),
          radius: force.radius / placement.unit,
          height: force.height / placement.unit,
          speed: force.speed,
        };
      case 'accelerate':
        return {
          kind: 'accelerate',
          shape: shapeOf(force.shape, placement),
          acceleration: [force.acceleration[0], force.acceleration[1], force.acceleration[2]],
        };
      case 'damp':
        return { kind: 'damp', shape: shapeOf(force.shape, placement), rate: force.rate };
    }
  });
}

/**
 * The pushes of the scene's kicks: the box a kick's column stands in gains its velocity, at
 * `density` kg/m³.
 */
export function kicksOf(
  kicks: readonly WorldKick[],
  placement: WorldPlacement,
  density: number,
): Push[] {
  return kicks.map(({ shape, velocity }) => {
    const base = metresOf(placement)(shape.base);
    const radius = shape.radius / placement.unit;
    const height = shape.height / placement.unit;
    return kickPush(
      {
        center: [base[0], base[1] + height / 2, base[2]],
        size: [2 * radius, height, 2 * radius],
      },
      [velocity[0], velocity[1], velocity[2]],
      density,
    );
  });
}
