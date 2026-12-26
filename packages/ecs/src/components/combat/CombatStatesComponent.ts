import type { SkillKey } from '@animation/locomotion/graph';
import { Component } from '../../core/ecs/Component';
import type { CastEffect } from './CastEffectsComponent';
import type { SkillSlotChange } from './SkillSlotsComponent';

/**
 * A combat mode: while it is on, the character's default behaviour branches — an attack
 * started afresh plays `attack` (a skill of the attack combo), the keys cast the skills `keys`
 * maps them to, and a mode model (ModeModelsComponent) draws the character. One mode is on per
 * layer; a mode opened on a layer replaces the one on it.
 */
export interface CombatModeDef {
  id: string;
  layer: string;
  attack?: string;
  keys?: Partial<Record<SkillKey, string>>;
  // The graph's bool for the mode's own stand and dodges (MODE_PARAM), raised while it is on;
  // a character in such a mode does not jump
  locomotion?: string;
}

/**
 * What a character's combat is in: a cast of a skill (id: the skill), a combat mode (id: the
 * mode), a change of the skill a key casts (id: the key), a pause of a mode's clock (id: the
 * mode) or an effect of a cast on the world (id: the effect's kind).
 */
export type CombatStateKind = 'cast' | 'mode' | 'key' | 'pause' | 'effect';

/**
 * Why a state ended: it ran its course (`completed`: a cast played out), something cut it
 * short (`interrupted`: another cast, a mode replacing it on its layer), its time ran out
 * (`expired`), an action closed it (`released`), or the character left combat (`unloaded`).
 * A state its owner holds ends with its owner, for the owner's reason.
 */
export type CombatExitReason = 'completed' | 'interrupted' | 'expired' | 'released' | 'unloaded';

/**
 * How long a state an action opens lasts: `seconds`; within the cast whose event opened it,
 * until that cast's timeline reaches `until` (`window`); as long as the state whose event
 * opened it (`owner`); until an action closes it (`endless`).
 */
export type CombatLifetime =
  | { kind: 'seconds'; seconds: number }
  | { kind: 'window'; until: number }
  | { kind: 'owner' }
  | { kind: 'endless' };

/**
 * A point a character's combat passes: a state entering (whatever led to it, or the cast of
 * `cause`) or exiting (of any reason, or of `reason`), a cast of `skill` reaching `at` seconds
 * of its timeline — a marker —, or a press of a key a key state puts the instant skill `skill`
 * on (one with nothing to play) — a signal. A marker and a signal neither begin nor end
 * anything by themselves.
 */
export type CombatEvent =
  | { kind: 'enter'; state: CombatStateKind; id: string; cause?: string }
  | { kind: 'exit'; state: CombatStateKind; id: string; reason?: CombatExitReason }
  | { kind: 'marker'; skill: string; at: number }
  | { kind: 'signal'; skill: string };

/** What a hook does when its event comes. */
export type CombatAction =
  | { kind: 'openMode'; mode: string; lifetime: CombatLifetime }
  | { kind: 'closeMode'; mode: string }
  // Stops the clock of the mode on while it lasts
  | { kind: 'pauseMode'; mode: string; lifetime: CombatLifetime }
  // Changes the skill a key casts (SkillSlotsComponent): for good, or as a key state of the
  // change's lifetime
  | { kind: 'changeKey'; change: SkillSlotChange }
  // Does something to the world around (CastEffectsComponent) while it lasts
  | { kind: 'effect'; effect: CastEffect; lifetime: CombatLifetime };

export interface CombatHook {
  on: CombatEvent;
  action: CombatAction;
}

/** A state on now. */
export interface CombatState {
  kind: CombatStateKind;
  id: string;
  // The state it ends with; none for a state on its own
  owner: CombatState | undefined;
  children: CombatState[];
  // Undoes what entering it did, newest last; told why it ended
  undo: ((reason: CombatExitReason) => void)[];
  // Seconds left (Infinity for none), of `duration`; the clock stands while `paused` is above 0
  remaining: number;
  duration: number;
  paused: number;
  // The skill whose cast led to it: the cast itself, or the cast whose event opened it or its
  // opener
  cause: string | undefined;
  // A key state's end on its owning cast's timeline
  until?: number;
  // A cast state's SkillCastComponent.cast, and the index of its next marker
  cast?: number;
  marker?: number;
  open: boolean;
}

export interface CombatStatesProps {
  modes?: readonly CombatModeDef[];
  hooks?: readonly CombatHook[];
}

/**
 * A character's combat as states and the points they pass (CombatStateSystem dispatches): its
 * casts, combat modes and key changes enter and exit with a reason, a cast's timeline passes
 * markers, and the hooks the character's skills and modes registered run on those events. A
 * state an action opens may be owned by the state whose event opened it, and ends whenever that
 * one does, however; what entering a state did is undone as it exits.
 */
export class CombatStatesComponent extends Component {
  static componentName = 'CombatStates';

  modes: ReadonlyMap<string, CombatModeDef> = new Map();
  // The hooks by event: `enter|mode|id`, `exit|cast|id`, `signal|skill`; a skill's markers by
  // time
  private hooks = new Map<string, CombatHook[]>();
  markers: ReadonlyMap<string, readonly CombatHook[]> = new Map();
  // The states on, oldest first
  states: CombatState[] = [];
  // The cast state on, as the character's SkillCastComponent last reported it
  cast: CombatState | undefined = undefined;

  constructor(props: CombatStatesProps) {
    super(CombatStatesComponent.componentName);
    this.assign(props);
  }

  /** The hooks of a state's entering, or exiting for `reason`. */
  hooksOf(
    event: 'enter' | 'exit',
    state: CombatState,
    reason?: CombatExitReason,
  ): readonly CombatHook[] {
    const hooks = this.hooks.get(`${event}|${state.kind}|${state.id}`) ?? [];
    return hooks.filter(({ on }) => {
      if (on.kind === 'enter') return on.cause === undefined || on.cause === state.cause;
      return on.kind !== 'exit' || on.reason === undefined || on.reason === reason;
    });
  }

  /** The hooks of a press of a key casting the instant skill `skill`. */
  signalHooks(skill: string): readonly CombatHook[] {
    return this.hooks.get(`signal|${skill}`) ?? [];
  }

  /** The states on of `kind` (and `id`). */
  on(kind: CombatStateKind, id?: string): CombatState[] {
    return this.states.filter(
      (state) => state.kind === kind && (id === undefined || state.id === id),
    );
  }

  /**
   * Ends every state, newest first, undoing what entering each did: the character leaves
   * combat. No hook runs.
   */
  unload(): void {
    for (const state of [...this.states].reverse()) {
      if (!state.open) continue;
      state.open = false;
      for (const undo of [...state.undo].reverse()) undo('unloaded');
    }
    this.states = [];
    this.cast = undefined;
  }

  recreate(props: CombatStatesProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.modes = new Map();
    this.hooks = new Map();
    this.markers = new Map();
    this.states = [];
    this.cast = undefined;
  }

  private assign({ modes = [], hooks = [] }: CombatStatesProps): void {
    this.modes = new Map(modes.map((mode) => [mode.id, mode]));
    const byEvent = new Map<string, CombatHook[]>();
    const markers = new Map<string, CombatHook[]>();
    for (const hook of hooks) {
      const { on } = hook;
      const [index, key] =
        on.kind === 'marker'
          ? [markers, on.skill]
          : on.kind === 'signal'
            ? [byEvent, `signal|${on.skill}`]
            : [byEvent, `${on.kind}|${on.state}|${on.id}`];
      index.set(key, [...(index.get(key) ?? []), hook]);
    }
    for (const list of markers.values()) {
      list.sort((a, b) => markerAt(a) - markerAt(b));
    }
    this.hooks = byEvent;
    this.markers = markers;
  }
}

function markerAt(hook: CombatHook): number {
  return hook.on.kind === 'marker' ? hook.on.at : 0;
}
