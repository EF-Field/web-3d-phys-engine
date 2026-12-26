/**
 * A prop shown and put away by an Animator parameter of its host's clip, with a transition each
 * way: shown, hidden, or between the two while its appear / disappear entity render VFX play.
 * Driven once per frame by the parameter: the state is set from the curve value first, then the
 * transition effects advance, as for a display weapon in Character Info.
 *
 * Forced states that a UI page could set from outside the curve are not modelled: nothing in the
 * data sets them.
 */
export enum ToggleState {
  Hide = 0,
  Show = 1,
  AnimateHide = 2,
  AnimateShow = 3,
}

/** What a transition does to the prop's appear / disappear effects. */
export interface ToggleTransition {
  state: ToggleState;
  // The bundle stops both effect lists on every transition; then it plays at most one
  play: 'appear' | 'disappear' | undefined;
}

/** Whether the prop is drawn in `state` (only HIDE hides it). */
export function toggleDrawn(state: ToggleState): boolean {
  return state !== ToggleState.Hide;
}

/** The state a prop rests in with no transition behind it: the clip's wish, settled. */
export function settledToggleState(value: number, shownAtMost: number): ToggleState {
  return value <= shownAtMost ? ToggleState.Show : ToggleState.Hide;
}

/**
 * One frame of the state machine. `vfxTime` is the seconds since the last transition,
 * `delta` the frame's time step. Returns the frame's transitions in order (a prop put away with a
 * disappear delay shorter than the frame goes through both) and the state's time after the frame.
 */
export function stepToggle(
  state: ToggleState,
  vfxTime: number,
  value: number,
  delta: number,
  disappearDuration: number,
  shownAtMost: number,
): { transitions: ToggleTransition[]; state: ToggleState; vfxTime: number } {
  const transitions: ToggleTransition[] = [];
  let transition: ToggleTransition | undefined;
  if (value <= shownAtMost) {
    if (state !== ToggleState.AnimateShow && state !== ToggleState.Show) {
      transition = { state: ToggleState.AnimateShow, play: 'appear' };
    }
  } else if (state === ToggleState.Show || state === ToggleState.AnimateShow) {
    // SwitchWeaponState ignores ANIMATE_HIDE from HIDE (and repeats of itself)
    transition = { state: ToggleState.AnimateHide, play: 'disappear' };
  }
  if (transition) {
    transitions.push(transition);
    state = transition.state;
    vfxTime = 0;
  }
  // The effect time runs on the frame a transition happens in too
  vfxTime += delta;
  if (state === ToggleState.AnimateHide && vfxTime >= disappearDuration) {
    transitions.push({ state: ToggleState.Hide, play: undefined });
    return { transitions, state: ToggleState.Hide, vfxTime: 0 };
  }
  return { transitions, state, vfxTime };
}

// The machine ticks once per frame; the viewer replays its frames at a fixed rate on the host's
// clip clock, so a paused or sought clip shows the state its play reaches
export const TOGGLE_STEP = 1 / 60;

/** A transition, on the timeline's own clock. */
export interface ToggleEvent {
  at: number;
  transition: ToggleTransition;
}

/** What a timeline reads of the host's playing clip. */
export interface ToggleClip {
  // Identity of the playing clip; another one is a clip change
  clip: object;
  // The clip's played seconds (its state's clock, AnimPlayback.elapsed)
  elapsed: number;
  // The parameter at a played time; undefined when the clip does not carry it
  value(played: number): number | undefined;
  // Whether the prop is drawn while the clip does not drive the parameter (the owner's rule
  // for those clips); the state rests there, so a clip that drives it starts from it
  undriven: boolean;
}

/**
 * The state machine run over a host's clip play. Its clock (`time`) is the host's play since the
 * timeline last restarted: it runs on across clip changes — the state and its pending disappear
 * carry into the next clip, as a machine run through Animator states does — and restarts when the
 * play is sought back (or on `restart()`), settling on what the clip wants at its start with no
 * transition behind it.
 */
export class ToggleTimeline {
  state = ToggleState.Hide;
  // Whether the playing clip drives the parameter; when it does not, the state follows `undriven`
  driven = false;
  private vfxTime = 0;
  private clip: object | undefined = undefined;
  // Frames replayed: of the playing clip, and since the restart (counted, not summed, so a
  // long play does not drift off the clip's played time)
  private playedFrames = 0;
  private frames = 0;
  private restartPending = true;

  /** Seconds of play since the timeline restarted: the clock its events are on. */
  get time(): number {
    return this.frames * TOGGLE_STEP;
  }

  restart(): void {
    this.restartPending = true;
  }

  /**
   * Runs the machine's frames up to the clip's played time. Returns the transitions they made, or
   * 'restarted' when the timeline started over (its earlier events no longer hold).
   */
  update(
    clip: ToggleClip,
    disappearDuration: number,
    shownAtMost: number,
  ): { restarted: boolean; events: ToggleEvent[] } {
    const events: ToggleEvent[] = [];
    let restarted = false;
    const sought = clip.clip === this.clip && clip.elapsed < this.playedFrames * TOGGLE_STEP;
    if (this.restartPending || sought) {
      restarted = true;
      this.restartPending = false;
      this.frames = 0;
      this.playedFrames = 0;
      this.vfxTime = 0;
      const start = clip.value(0);
      this.state =
        start === undefined
          ? clip.undriven
            ? ToggleState.Show
            : ToggleState.Hide
          : settledToggleState(start, shownAtMost);
    } else if (clip.clip !== this.clip) {
      this.playedFrames = 0;
    }
    this.clip = clip.clip;

    while ((this.playedFrames + 1) * TOGGLE_STEP <= clip.elapsed) {
      this.playedFrames++;
      this.frames++;
      const hide = clip.value(this.playedFrames * TOGGLE_STEP);
      if (hide === undefined) {
        this.state = clip.undriven ? ToggleState.Show : ToggleState.Hide;
        this.vfxTime = 0;
        continue;
      }
      const next = stepToggle(
        this.state,
        this.vfxTime,
        hide,
        TOGGLE_STEP,
        disappearDuration,
        shownAtMost,
      );
      this.state = next.state;
      this.vfxTime = next.vfxTime;
      for (const transition of next.transitions) events.push({ at: this.time, transition });
    }
    this.driven = clip.value(this.playedFrames * TOGGLE_STEP) !== undefined;
    return { restarted, events };
  }
}
