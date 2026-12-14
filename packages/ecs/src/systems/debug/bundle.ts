import type { System } from '../../core/ecs/System';
import { systemBundle } from '../../core/ecs/SystemBundle';
import type { IWorld } from '../../core/ecs/types';
import { AirWaveViewSystem } from './AirWaveViewSystem';
import { FieldWellViewSystem } from './FieldWellViewSystem';
import { ForceFieldViewSystem } from './ForceFieldViewSystem';
import { SelectionMarkerSystem } from './SelectionMarkerSystem';
import { VortexViewSystem } from './VortexViewSystem';
import { WaveViewSystem } from './WaveViewSystem';
import { StrikeViewSystem, type StrikeViewOptions } from './StrikeViewSystem';

/**
 * The debug views, each a bundle of its own under its name, registered only while it is shown
 * (showDebugView) and removed whole, with all it drew, once it is not (hideDebugView), so no
 * system of a view that is off runs. What a view shows is kept by whoever switches it and handed
 * to its factory, so it outlives the view.
 */
export const DEBUG_VIEWS = {
  // The outlines of entities' bounds (entities/selection.ts): shown with the first outline, the
  // view hides itself once none is left
  selectionMarkers: () => [new SelectionMarkerSystem()],
  // The volumes the strikes act with, left drawn and fading
  strikeView: (options: StrikeViewOptions) => [new StrikeViewSystem(options)],
  // The air waves the strikes throw, each a tube along its arc
  airWaves: () => [new AirWaveViewSystem()],
  // The waves the landings and impacts set off through the ground and the air, each where its
  // front has run to
  waves: () => [new WaveViewSystem()],
  // The vortices the blades shed, each the ring their loops leave, as thick as its core
  vortices: () => [new VortexViewSystem()],
  // Where the force fields bring things to rest, and the calm about each such place
  fieldWells: () => [new FieldWellViewSystem()],
  // The sources of the force fields, each a small star
  forceFields: () => [new ForceFieldViewSystem()],
} satisfies Record<string, (...args: never[]) => System[]>;

export type DebugView = keyof typeof DEBUG_VIEWS;

type DebugViewArgs<V extends DebugView> = Parameters<(typeof DEBUG_VIEWS)[V]>;

export function showDebugView<V extends DebugView>(
  world: IWorld,
  view: V,
  ...args: DebugViewArgs<V>
): void {
  if (world.hasSystems(view)) return;
  const systems = (DEBUG_VIEWS[view] as (...args: DebugViewArgs<V>) => System[])(...args);
  world.addSystems(systemBundle(view, systems));
}

export function hideDebugView(world: IWorld, view: DebugView): void {
  world.removeSystems(view);
}

export function debugViewShown(world: IWorld, view: DebugView): boolean {
  return world.hasSystems(view);
}
