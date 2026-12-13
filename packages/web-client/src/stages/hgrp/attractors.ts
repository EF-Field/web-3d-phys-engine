import { ForceFieldComponent } from '@ecs/components/physics/ForceFieldComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { ActiveCameraTag } from '@ecs/components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '@ecs/components/rendering/camera/Camera3DComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { createForceFieldEntity } from '@ecs/entities/areaEffects/forceField';
import { debugViewShown, hideDebugView, showDebugView } from '@ecs/systems/debug/bundle';
import { Physics } from '@physics';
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
const CORE = 0.5;
// Metres ahead of what the screen looks at an attractor is laid
const AHEAD = 3;

/**
 * What the next attractor is laid with: how far about it it reaches (a cylinder from the ground
 * up past the ball), how hard it pulls toward its center, how high over the ground the center
 * floats, how fast the motion of what it holds dies away, and whether it pulses: on for the first
 * `pulseOn` seconds of every `pulsePeriod`, off for the rest (a period of 0: always on).
 */
export const ATTRACTOR_PARAMS = {
  // m/s² toward the center a metre from it, falling off as the inverse square of the distance:
  // 90 beats gravity out to 3 m
  strength: { type: 'f32', label: 'attractorStrength', default: 90, min: 0, max: 400, step: 1 },
  // Of gravity: where its pull has fallen below this the attractor is not there, which is how
  // far it reaches
  floor: { type: 'f32', label: 'attractorFloor', default: 0.01, min: 0.001, max: 1, step: 0.001 },
  // Metres over the ground
  height: { type: 'f32', label: 'attractorHeight', default: 2, min: 0.3, max: 6, step: 0.1 },
  // Of the critical damping of its core: at 1 what it gathers comes to rest at the middle
  // without swinging through, below it swings, above it creeps in. It thins out with the pull
  damping: { type: 'f32', label: 'attractorDamping', default: 1, min: 0, max: 4, step: 0.05 },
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
 * Lays an attractor with `settings` ahead of what the middle of the screen looks at: a few metres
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
  const height = settings.height * unit;
  const dx = target[0] - eye[0];
  const dz = target[2] - eye[2];
  const across = Math.hypot(dx, dz);
  const ahead = across > 0 ? (AHEAD * unit) / across : 0;
  const ground = hgrpGroundUnder(
    world,
    [target[0] + dx * ahead, target[1], target[2] + dz * ahead],
    unit,
  );
  // The strength a metre away, brought in to the core's edge
  const law: Physics.Field.Law = {
    kind: 'radial',
    strength: -settings.strength / (CORE * CORE),
    core: CORE,
    falloff: 'inverseSquare',
  };
  const entity = createForceFieldEntity(world, {
    at: [ground[0], ground[1] + height, ground[2]],
    region: {
      kind: 'sphere',
      center: [0, 0, 0],
      radius: Physics.Field.reach(law, settings.floor * Physics.const.GRAVITY) * unit,
    },
    law,
    damping: settings.damping * Physics.Field.critical(law),
    pulse: { period: settings.pulsePeriod, on: settings.pulseOn },
  });
  entity.setLabel(ATTRACTOR);
}

/** Takes the newest attractor away, or every one. */
export function removeHGRPAttractors(world: World, all = false): void {
  const laid = attractorsOf(world);
  for (const entity of all ? laid : laid.slice(-1)) world.removeEntity(entity);
}

/**
 * Which of the force fields' debug views are drawn: their sources, each a small star, and the
 * places they bring things to rest, each with the calm about it, where the fields and gravity
 * together accelerate next to nothing.
 */
export const FIELD_VIEW_PARAMS = {
  showForceFields: { type: 'bool', default: true },
  showFieldWells: { type: 'bool', default: false },
} as const satisfies ParamSchema;

export type FieldViewSettings = ParamValues<typeof FIELD_VIEW_PARAMS>;

const FIELD_VIEWS = { showForceFields: 'forceFields', showFieldWells: 'fieldWells' } as const;

export function hgrpFieldViews(world: World): FieldViewSettings {
  return {
    showForceFields: debugViewShown(world, 'forceFields'),
    showFieldWells: debugViewShown(world, 'fieldWells'),
  };
}

// Each is a debug view (DEBUG_VIEWS): registered while shown, removed with all it drew once not
export function setHGRPFieldView(
  world: World,
  view: keyof FieldViewSettings,
  shown: boolean,
): void {
  if (shown) showDebugView(world, FIELD_VIEWS[view]);
  else hideDebugView(world, FIELD_VIEWS[view]);
}

/** Shows the views that are on from the start (FIELD_VIEW_PARAMS' defaults). */
export function installHGRPFieldViews(world: World): void {
  for (const view of Object.keys(FIELD_VIEWS) as (keyof FieldViewSettings)[]) {
    if (FIELD_VIEW_PARAMS[view].default) showDebugView(world, FIELD_VIEWS[view]);
  }
}
