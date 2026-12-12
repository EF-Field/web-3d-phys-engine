import { ForceFieldComponent } from '@ecs/components/physics/ForceFieldComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { ActiveCameraTag } from '@ecs/components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '@ecs/components/rendering/camera/Camera3DComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { createForceFieldEntity } from '@ecs/entities/areaEffects/forceField';
import type { Physics } from '@physics';
import type { ParamSchema, ParamValues } from '@renderer/params/schema';
import { hgrpStage } from './characters';
import { hgrpGroundUnder } from './props';

// Attractors laid by hand to try the props on: force fields that gather what they reach into a
// ball floating over the ground, until taken away. Once laid, an attractor is its entity's
// components and nothing else: its center the transform, its reach, pull and damping the force
// field's

const ATTRACTOR = 'hgrp-attractor';
// Metres: the ball's core, within which the pull grows from nothing, so what it gathers comes to
// rest about the center instead of crossing it
const CORE = 0.25;

/**
 * What the next attractor is laid with: how far about it it reaches (a cylinder from the ground
 * up past the ball), how hard it pulls toward its center, how high over the ground the center
 * floats, how fast the motion of what it holds dies away, and whether it pulses: on for the first
 * `pulseOn` seconds of every `pulsePeriod`, off for the rest (a period of 0: always on).
 */
export const ATTRACTOR_PARAMS = {
  // Metres
  range: { type: 'f32', label: 'attractorRange', default: 3, min: 0.5, max: 10, step: 0.1 },
  // m/s² toward the center; above gravity's the ball holds up against it
  strength: { type: 'f32', label: 'attractorStrength', default: 40, min: 0, max: 200, step: 1 },
  // Metres over the ground
  height: { type: 'f32', label: 'attractorHeight', default: 2, min: 0.3, max: 6, step: 0.1 },
  // 1/s
  damping: { type: 'f32', label: 'attractorDamping', default: 2, min: 0, max: 10, step: 0.1 },
  // Seconds
  pulsePeriod: {
    type: 'f32',
    label: 'attractorPulsePeriod',
    default: 0,
    min: 0,
    max: 5,
    step: 0.1,
  },
  pulseOn: { type: 'f32', label: 'attractorPulseOn', default: 0.4, min: 0.05, max: 5, step: 0.05 },
} as const satisfies ParamSchema;

export type AttractorSettings = ParamValues<typeof ATTRACTOR_PARAMS>;

/** The attractors laid, oldest first. */
function attractorsOf(world: World): Entity[] {
  return world
    .getEntitiesWithComponents([ForceFieldComponent, Transform3DComponent])
    .filter((entity) => entity.getLabel() === ATTRACTOR);
}

/** How many attractors are laid. */
export function hgrpAttractorCount(world: World): number {
  return attractorsOf(world).length;
}

/**
 * Lays an attractor with `settings` ahead of what the middle of the screen looks at: its reach
 * out along the view, over the ground there, so its ball stands in view beside that point rather
 * than on it (the followed character, in control mode). Turning the camera or moving lays the
 * next one elsewhere.
 */
export function addHGRPAttractor(world: World, settings: AttractorSettings): void {
  const camera = world.getEntitiesWithComponents([ActiveCameraTag])[0];
  const target = camera?.tryGetComponent(Camera3DComponent)?.target;
  const eye = camera?.tryGetComponent(Transform3DComponent)?.position;
  if (!target || !eye) return;
  const unit = hgrpStage.globalScale;
  const range = settings.range * unit;
  const height = settings.height * unit;
  const dx = target[0] - eye[0];
  const dz = target[2] - eye[2];
  const across = Math.hypot(dx, dz);
  const ahead = across > 0 ? range / across : 0;
  const ground = hgrpGroundUnder(
    world,
    [target[0] + dx * ahead, target[1], target[2] + dz * ahead],
    unit,
  );
  const entity = createForceFieldEntity(world, {
    at: [ground[0], ground[1] + height, ground[2]],
    region: { kind: 'cylinder', base: [0, -height, 0], radius: range, height: height + range },
    law: { kind: 'radial', strength: -settings.strength, core: CORE },
    damping: settings.damping,
    pulse: { period: settings.pulsePeriod, on: settings.pulseOn },
  });
  entity.setLabel(ATTRACTOR);
}

/** Takes the newest attractor away, or every one. */
export function removeHGRPAttractors(world: World, all = false): void {
  const laid = attractorsOf(world);
  for (const entity of all ? laid : laid.slice(-1)) world.removeEntity(entity);
}
