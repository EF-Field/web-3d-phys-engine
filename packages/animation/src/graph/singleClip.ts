import type { AnimGraphDef, AnimOverlayDef } from './graph';

/** The state a single clip plays as: a named state with overlays on its clock. */
export interface SingleClipState {
  path: string;
  overlays?: readonly AnimOverlayDef[];
  // Whether the state's own motion loops
  motionLoops: boolean;
  speed?: number;
}

/** How a looped clip whose motion does not loop is entered again at its end. */
export interface SingleClipReplay {
  // Seconds the transition back into its start takes
  blend: number;
  // Whether the pose it ended in decays into its start (inertialization) rather than crossfades
  inertial: boolean;
  // Entered again each time it has played this many of its own lengths, held at its end until
  // then; 1 when undefined
  lengths?: number;
}

/**
 * A graph that plays one clip, looped or held at its end, bare or as `state`. Looped, a state
 * whose motion does not loop is entered again at its end, so its clock — which whatever hangs
 * off the state runs on — starts over, while a looping motion runs on. `replay` says the motion
 * does not loop, bare or as `state`, and how it is entered again.
 */
export function singleClipGraph(
  clip: string,
  options: { loop: boolean; state?: SingleClipState; replay?: SingleClipReplay },
): AnimGraphDef {
  const { loop, state, replay } = options;
  const replays = loop && (replay !== undefined || state?.motionLoops === false);
  if (!state && !replays) return { name: clip, root: { kind: 'clip', clip, loop } };
  const path = state?.path ?? clip;
  return {
    name: clip,
    root: {
      kind: 'stateMachine',
      entry: path,
      states: {
        [path]: {
          kind: 'clip',
          clip,
          loop: loop && !replays,
          ...(state && { speed: state.speed ?? 1, overlays: state.overlays }),
        },
      },
      transitions: replays
        ? [
            {
              from: path,
              to: path,
              exitTime: replay?.lengths ?? 1,
              duration: replay?.blend ?? 0,
              ...(replay && { inertial: replay.inertial }),
            },
          ]
        : [],
    },
  };
}
