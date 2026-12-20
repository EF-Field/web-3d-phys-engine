import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { ActiveCameraTag } from '@ecs/components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '@ecs/components/rendering/camera/Camera3DComponent';
import { CameraControlComponent } from '@ecs/components/rendering/camera/CameraControlComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { Game } from '../../game/Game';
import type { GameLoop } from '../../game/GameLoop';
import { cameraViews } from '../camera/views';
import { frameSampleStore } from '../hgrp/frameSample';

// What a stage's workbench is connected to: the world and the loop it runs on. The stage-neutral
// parts of the workbench (the camera, the view gizmo, the performance readings) read them here,
// whichever stage connected them.
// Live bindings: an importer reads the current value (and narrows it like a local)
export let workbenchWorld: World | undefined;
export let workbenchLoop: GameLoop | undefined;

/** Connects a stage's workbench to the world; the returned function disconnects it. */
export function connectWorkbenchWorld(world: World): () => void {
  workbenchWorld = world;
  workbenchLoop = Game.getInstance().getGameLoop();
  return () => {
    workbenchWorld = undefined;
    workbenchLoop = undefined;
  };
}

export function getWorkbenchWorld(): World | undefined {
  return workbenchWorld;
}

export function getWorkbenchLoop(): GameLoop | undefined {
  return workbenchLoop;
}

export function getActiveCameraComponents():
  | {
      entity: Entity;
      control: CameraControlComponent;
      camera: Camera3DComponent;
      transform: Transform3DComponent;
    }
  | undefined {
  if (!workbenchWorld) return undefined;
  const entity = workbenchWorld.getEntitiesWithComponents([ActiveCameraTag])[0] as
    | Entity
    | undefined;
  if (!entity) return undefined;
  const control = entity.getComponent<CameraControlComponent>(CameraControlComponent.componentName);
  const camera = entity.getComponent<Camera3DComponent>(Camera3DComponent.componentName);
  const transform = entity.getComponent<Transform3DComponent>(Transform3DComponent.componentName);
  if (!control || !camera || !transform) return undefined;
  return { entity, control, camera, transform };
}

// ---- View orientation ----

/** The active camera's screen axes in world space (unit): right, and up. */
export interface ViewBasis {
  right: [number, number, number];
  up: [number, number, number];
}

const FRONT_VIEW: ViewBasis = { right: [1, 0, 0], up: [0, 1, 0] };

// Rounded so a camera at rest, or turning by less than the gizmo can show, stores no new sample
const roundAxis = (m: Float32Array, i: number): [number, number, number] => [
  Math.round(m[i] * 1000) / 1000,
  Math.round(m[i + 4] * 1000) / 1000,
  Math.round(m[i + 8] * 1000) / 1000,
];

function sampleViewBasis(): ViewBasis {
  const view = getActiveCameraComponents()?.camera.getViewMatrix();
  // The view matrix's rows are the camera's axes: row 0 right, row 1 up
  return view ? { right: roundAxis(view, 0), up: roundAxis(view, 1) } : FRONT_VIEW;
}

export const viewBasis = frameSampleStore(sampleViewBasis);

/** Looks at the subject from the end of a world axis: the camera moves out along it. */
export function viewFromAxis(direction: [number, number, number]): void {
  const views = cameraViews();
  if (!views.isOrbiting()) return;
  if (direction[1] !== 0) {
    views.setPose({ elevation: (Math.sign(direction[1]) * Math.PI) / 2 });
  } else {
    views.setPose({ azimuth: Math.atan2(direction[0], direction[2]), elevation: 0 });
  }
}

// Radians per px a drag across the view gizmo turns the camera
const GIZMO_ORBIT_RATE = 0.01;

/** Turns the orbit camera as a drag across the canvas would. */
export function orbitCameraBy(dx: number, dy: number): void {
  const views = cameraViews();
  const goal = views.current();
  if (!goal || !views.isOrbiting()) return;
  views.setPose({
    azimuth: goal.azimuth - dx * GIZMO_ORBIT_RATE,
    elevation: goal.elevation + dy * GIZMO_ORBIT_RATE,
  });
}
