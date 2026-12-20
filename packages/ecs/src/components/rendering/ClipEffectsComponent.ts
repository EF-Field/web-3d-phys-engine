import type { ReadonlyMat4 } from 'gl-matrix';
import type { VfxEffect } from '@renderer/assets/vfx/types';
import { Component } from '../../core/ecs/Component';
import type { ParticleEffectResources } from '@renderer/assets/vfx/resources';
import type { SocketFollow } from './SocketComponent';

/** One effect a clip spawns when it starts playing. */
export interface ClipEffectTrigger {
  // Key into ClipEffectsComponent.effects
  effect: string;
  // The carrying node, as an index into the host model's nodes
  node: number;
  // From the node's frame to the mount the effect is authored under, column-major 4x4
  local: ReadonlyMat4;
  // How a carried root follows the mount
  follow: SocketFollow;
  // Placed where the mount is when it spawns — its point and rotation, at the firing
  // Animator object's local scale (`animatorScale`) — then left in world space
  stationary: boolean;
  animatorScale: readonly [number, number, number];
  // Removed with its live particles once its state is left: when the crossfade out of it ends
  // (finishWhenExit), or as soon as a transition out of it begins (finishWhenTransition);
  // otherwise it plays out on its own
  finishOnExit: boolean;
  finishOnTransition: boolean;
  // The host's EntityRenderHelper the effect follows (EntityRenderVfxComponent helper key),
  // when it hangs on that helper's own object: the effect's entity render VFX play there from
  // its start to its end (EffectInstance.PlayRenderVfx / OnStopRendererVfx on the follow
  // target). An effect on any other node has no helper to play them on.
  rendererHelper?: number;
  // When in the clip it plays, for one the clip does not start with: the seconds of the clip it is
  // there for, from its own second `in`. It goes by the playhead, so a looping clip plays it
  // again each time round
  span?: { start: number; duration: number; in: number };
}

export interface LoadedClipEffect {
  effect: VfxEffect;
  resources: ParticleEffectResources;
}

/** The triggers of one Animator state that plays a clip. */
export interface ClipEffectState {
  // Its path in the controller ('Base Layer.Weapon.FromEquip')
  name: string;
  triggers: readonly ClipEffectTrigger[];
}

export interface ClipEffectsProps {
  // By clip name (AnimationClip.name): the states that play it, at least one each
  byClip: ReadonlyMap<string, readonly ClipEffectState[]>;
}

/** An effect ClipEffectSystem spawned, by entity id. */
export interface SpawnedClipEffect {
  entity: string;
  trigger: ClipEffectTrigger;
}

/** One left over from the previous clip, still playing out. */
export interface LeftoverClipEffect {
  entity: string;
  // The new clip's played time at the change (its state's clock, AnimPlayback.elapsed): a seek
  // back before it leaves that clip's past
  handoff: number;
  // The state it finishes with (ClipEffectTrigger.finishOnExit): removed once the host's graph
  // no longer fades out of it
  exitsWith?: string;
}

/**
 * The effects a skinned entity's clips bring with them (an Animator state's effects in Unity).
 * Several states can play one clip with different effects (a page reached from two others);
 * which of them the clip stands for is the host's AnimatorStateComponent's state of the clip
 * (the first state here when the host has none). ClipEffectSystem spawns that state's triggers
 * when the host starts playing the clip, and swaps them when the state changes, each a
 * ParticleEffectComponent entity on the host's clip clock — effect time = played time - clip
 * start — so pausing or scrubbing the clip pauses or scrubs its effects. A trigger whose
 * effect is not in `effects` yet spawns once it is added; the clip clock makes it start where
 * it would have been.
 */
export class ClipEffectsComponent extends Component {
  static componentName = 'ClipEffects';

  byClip: ReadonlyMap<string, readonly ClipEffectState[]> = new Map();
  // The effects the triggers name, filled by whoever loads them
  readonly effects = new Map<string, LoadedClipEffect>();
  // Owned by ClipEffectSystem: the clip whose effects are spawned, the state it was played as,
  // its spawned effects and the previous clip's still playing out
  clip: string | undefined = undefined;
  state: string | undefined = undefined;
  spawned: SpawnedClipEffect[] = [];
  leftovers: LeftoverClipEffect[] = [];
  // The host's played time at the last update: the old clip's clock at a clip change
  lastElapsed = 0;
  // Set to drop every spawned and leftover effect on the next update and spawn the playing
  // clip's afresh: the picture of a clip at a time, with nothing carried from before
  restart = false;

  constructor(props: ClipEffectsProps) {
    super(ClipEffectsComponent.componentName);
    this.byClip = props.byClip;
  }

  /** The states that play `clip`, empty when it brings no effects. */
  statesOf(clip: string): readonly ClipEffectState[] {
    return this.byClip.get(clip) ?? [];
  }

  /**
   * The triggers `clip` fires played as the state at full path `state` — none for a state that
   * fires no effects — or, with no state given, as the first state that plays it.
   */
  triggersOf(clip: string, state: string | undefined): readonly ClipEffectTrigger[] {
    const states = this.statesOf(clip);
    const played = state === undefined ? states[0] : states.find(({ name }) => name === state);
    return played?.triggers ?? [];
  }

  recreate(props: ClipEffectsProps): void {
    this.reset();
    this.byClip = props.byClip;
  }

  reset(): void {
    super.reset();
    this.byClip = new Map();
    this.effects.clear();
    this.clip = undefined;
    this.state = undefined;
    this.spawned = [];
    this.leftovers = [];
    this.lastElapsed = 0;
    this.restart = false;
  }
}
