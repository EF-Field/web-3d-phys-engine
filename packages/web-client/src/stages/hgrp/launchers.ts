import { PropLauncherComponent } from '@ecs/components/physics/PropLauncherComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { createPropLauncher } from '@ecs/entities/propLauncher';
import type { ParamSchema, ParamValues } from '@renderer/params/schema';
import { hgrpStage } from './characters';
import { CUBE_EDGE, hgrpCubeField, hgrpGroundAhead, massOf } from './props';

// Launchers laid by hand to play with the props: each throws cubes of its own density at the controlled
// character, to be struck as they come. Once laid, a launcher is its entity's components and
// nothing else: where it stands the transform, its rate, speed and spread the launcher's

const LAUNCHER = 'hgrp-launcher';
// Metres ahead of what the screen looks at a launcher is laid, and its ball's radius
const AHEAD = 8;
const RADIUS = 0.15;

/** What the next launcher is laid with. */
export const LAUNCHER_PARAMS = {
  // Cubes a second
  launcherRate: { type: 'f32', default: 1, min: 0.1, max: 20, step: 0.1 },
  // m/s along the ground: slower throws rise higher to reach as far
  launcherSpeed: { type: 'f32', default: 6, min: 1, max: 30, step: 0.5 },
  // Metres: the disc about the character's middle the cubes come through somewhere
  launcherSpread: { type: 'f32', default: 0.5, min: 0, max: 5, step: 0.1 },
  // Metres over the ground it stands
  launcherHeight: { type: 'f32', default: 1.5, min: 0.2, max: 6, step: 0.1 },
  // Metres: the edge of the cubes it throws, give or take a fifth
  launcherSize: { type: 'f32', default: 0.3, min: 0.05, max: 1, step: 0.05 },
  // Kilograms a cubic metre of them, foam's: a blow knocks them away, the wind moves them
  launcherDensity: { type: 'f32', default: 30, min: 1, max: 1000, step: 1 },
} as const satisfies ParamSchema;

export type LauncherSettings = ParamValues<typeof LAUNCHER_PARAMS>;

/** The launchers laid, oldest first. */
function launchersOf(world: World): Entity[] {
  return world
    .getEntitiesWithComponents([PropLauncherComponent])
    .filter((entity) => entity.getLabel() === LAUNCHER);
}

/** How many launchers are laid. */
export function hgrpLaunchers(world: World): number {
  return launchersOf(world).length;
}

/** Lays a launcher with `settings` ahead of what the middle of the screen looks at. */
export function addHGRPLauncher(world: World, settings: LauncherSettings): void {
  const unit = hgrpStage.globalScale;
  const ground = hgrpGroundAhead(world, AHEAD, unit);
  if (!ground) return;
  const cubes = hgrpCubeField(world);
  const laid = launchersOf(world).length;
  const size = settings.launcherSize / CUBE_EDGE;
  const entity = createPropLauncher(
    world,
    [ground[0], ground[1] + settings.launcherHeight * unit, ground[2]],
    RADIUS * unit,
    {
      field: cubes.id,
      kind: 0,
      rate: settings.launcherRate,
      speed: settings.launcherSpeed,
      spread: settings.launcherSpread,
      size: [0.8 * size, 1.2 * size],
      mass: massOf(settings.launcherDensity),
      seed: 17 + laid,
    },
  );
  entity.setLabel(LAUNCHER);
}

/** Takes the newest launcher away, or every one. */
export function removeHGRPLaunchers(world: World, all = false): void {
  const laid = launchersOf(world);
  for (const entity of all ? laid : laid.slice(-1)) world.removeEntity(entity);
}
