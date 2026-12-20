import type { AnimGraphDef } from '@animation/graph/graph';
import { AnimGraphInstance, compileAnimGraph } from '@animation/graph/program';
import { AnimGraphComponent, type ClipPick } from '../components/rendering/AnimGraphComponent';
import { MoveIntentComponent } from '../components/movement/MoveIntentComponent';
import { Entity } from '../core/ecs/Entity';

// Seconds the pose takes to ease into a clip played over a graph, and back out of it
const OVER_BLEND = 0.25;

/**
 * Plays one clip on a character whose graph is a state machine driven from outside (its
 * locomotion), which is put back to its entry state and waits: the character stays under
 * control, and stands where it is. LocomotionAnimSystem ends the clip when the character is
 * asked to do anything, or once it has played out. Refused, returning false, for a character
 * asked to move right now.
 */
export function playClipOver(entity: Entity, graph: AnimGraphDef, pick: ClipPick): boolean {
  const playback = entity.tryGetComponent(AnimGraphComponent);
  const own = playback?.graph;
  const intent = entity.tryGetComponent(MoveIntentComponent);
  if (!playback || own?.program.root.kind !== 'stateMachine') return false;
  if (intent?.asksAnything()) return false;
  own.enter(own.program.root.names[own.program.machines[own.program.root.index].entry]);
  const instance = new AnimGraphInstance(compileAnimGraph(graph));
  instance.blendIn(OVER_BLEND);
  playback.over = instance;
  playback.pick = { ...pick };
  playback.current = undefined;
  return true;
}

/** Ends the clip played over the entity's graph, if any: the graph goes on from its entry state. */
export function endClipOver(entity: Entity): void {
  const playback = entity.tryGetComponent(AnimGraphComponent);
  if (!playback?.over) return;
  playback.over = undefined;
  playback.pick = undefined;
  playback.graph?.blendIn(OVER_BLEND);
}

/**
 * Plays one clip on the entity by hand: `graph` (a single-clip graph, singleClipGraph) from
 * `elapsed` seconds, recorded as `pick`. Leaves the playing / paused choice as it is.
 */
export function playClip(entity: Entity, graph: AnimGraphDef, pick: ClipPick, elapsed = 0): void {
  const playback = entity.tryGetComponent(AnimGraphComponent);
  if (!playback) return;
  const instance = new AnimGraphInstance(compileAnimGraph(graph));
  instance.seek(elapsed);
  playback.graph = instance;
  playback.over = undefined;
  playback.pick = { ...pick };
}

/** The clip the entity plays by hand; undefined while it plays any other graph, or none. */
export function clipPickOf(entity: Entity): ClipPick | undefined {
  return entity.tryGetComponent(AnimGraphComponent)?.pick;
}

/** Puts a graph that is not a pick on the entity (undefined: the bind pose). */
export function playGraph(entity: Entity, graph: AnimGraphInstance | undefined): void {
  const playback = entity.tryGetComponent(AnimGraphComponent);
  if (!playback) return;
  playback.graph = graph;
  playback.over = undefined;
  playback.pick = undefined;
}
