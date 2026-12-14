import { Physics } from '@physics';
import type { MoveTier } from '../../components/combat/CastEffectsComponent';
import {
  AirWaveComponent,
  type AirWaveProps,
  arcLength,
} from '../../components/physics/AirWaveComponent';
import { ColliderComponent } from '../../components/physics/ColliderComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import type { Entity } from '../../core/ecs/Entity';
import type { World } from '../../core/ecs/World';

/**
 * What a move's air blade is thrown with (ours: it is not the blade's momentum, the blade's own
 * is far too little): m/s, J for each metre of its edge, and m it reaches about its edge at its
 * middle. Its energy goes as its length, so how far it carries does not depend on how long
 * a swing it came of: the drag over its mass is ρ·C_d·2r·v² / (4·e), whatever its length.
 */
export const AIR_BLADE: Readonly<
  Record<MoveTier, { speed: number; energy: number; reach: number }>
> = {
  attack: { speed: 25, energy: 400, reach: 0.1 },
  skill: { speed: 35, energy: 1000, reach: 0.12 },
  ultimate: { speed: 50, energy: 2500, reach: 0.15 },
};
// Of the energy it is thrown with, what it ends at: below it the blade falls apart
export const AIR_BLADE_END = 0.05;
// Its drag coefficient across the air it flies into (a thin edge broadside on)
const DRAG_COEFFICIENT = 1;

export interface AirWaveEntityProps extends AirWaveProps {
  // World units: where its arc is measured from
  anchor: Physics.Vec3;
  // World units a metre
  unit: number;
}

/**
 * An air blade (AirWaveComponent) thrown at `anchor`, an entity of its own: it carries its
 * energy as a body moving at its velocity, and meets the air broadside on its edge. Its crescent
 * is its collider (a tube sensor, world units).
 */
export function createAirWaveEntity(world: World, props: AirWaveEntityProps): Entity {
  const length = arcLength(props.arc);
  const speed = Math.hypot(...props.velocity);
  if (!(length > 0) || !(speed > 0) || !(props.energy > props.endEnergy)) {
    throw new Error(`air blade: none (${length} m long, ${speed} m/s, ${props.energy} J)`);
  }
  const { anchor, unit, ...wave } = props;
  const entity = world.createEntity('areaEffect');
  entity.setLabel('airWave');
  entity.addComponent(
    world.createComponent(Transform3DComponent, {
      position: [...anchor],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    }),
  );
  const mass = (2 * props.energy) / (speed * speed);
  const dragArea = DRAG_COEFFICIENT * frontArea(props.arc, props.radii);
  entity.addComponent(world.createComponent(AirWaveComponent, { ...wave, mass, dragArea }));
  entity.addComponent(
    world.createComponent(ColliderComponent, {
      shape3D: {
        kind: 'tube',
        points: Array.from(props.arc, (value) => value * unit),
        radii: Array.from(props.radii, (value) => value * unit),
      },
    }),
  );
  world.addEntity(entity);
  return entity;
}

/**
 * A move's air blade about `arc` (metres, relative to its anchor), flying unit way `way`: what
 * its tier throws it with (AIR_BLADE), its crescent thickest at its middle and narrowing to its
 * tips. Nothing for an arc of no length.
 */
export function airBladeOf(
  arc: ArrayLike<number>,
  way: ArrayLike<number>,
  tier: MoveTier,
): AirWaveProps | undefined {
  const length = arcLength(arc);
  if (!(length > 0)) return undefined;
  const { speed, energy, reach } = AIR_BLADE[tier];
  return {
    arc,
    radii: crescent(arc, reach),
    velocity: [way[0] * speed, way[1] * speed, way[2] * speed],
    energy: energy * length,
    endEnergy: AIR_BLADE_END * energy * length,
  };
}

// Of its reach at its middle, what a blade reaches at its very ends
const TIP = 0.2;

// The reach about each point of an arc, `reach` at its middle, √sin of the way along: full over
// most of it, narrowing to its tips at its ends
function crescent(arc: ArrayLike<number>, reach: number): number[] {
  const length = arcLength(arc);
  const radii: number[] = [];
  let along = 0;
  for (let i = 0; i + 2 < arc.length; i += 3) {
    if (i > 0) {
      along += Math.hypot(arc[i] - arc[i - 3], arc[i + 1] - arc[i - 2], arc[i + 2] - arc[i - 1]);
    }
    radii.push(reach * Math.max(TIP, Math.sqrt(Math.sin((Math.PI * along) / length))));
  }
  return radii;
}

// m²: what an edge of reaches `radii` about `arc` puts across the air it flies into
function frontArea(arc: ArrayLike<number>, radii: ArrayLike<number>): number {
  let area = 0;
  for (let i = 3, n = 1; i + 2 < arc.length; i += 3, n++) {
    const segment = Math.hypot(
      arc[i] - arc[i - 3],
      arc[i + 1] - arc[i - 2],
      arc[i + 2] - arc[i - 1],
    );
    area += segment * (radii[n - 1] + radii[n]);
  }
  return area;
}
