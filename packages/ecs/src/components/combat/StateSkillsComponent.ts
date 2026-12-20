import type { AnimGraphInstance } from '@animation/graph/program';
import { Component } from '../../core/ecs/Component';

// A state of the character's animation graph that plays (part of) a skill's cast
export interface StateSkill {
  skill: string;
  // The state the cast begins in: a state of the same cast goes on with it, any other begins a
  // new one
  cast: string;
  // Seconds of the skill's timeline at which the state begins
  offset: number;
  // The timeline jumps there (SkillCastComponent.jump): entered from another state of the
  // cast, from where that one was; beginning a cast, from the timeline's start
  jumped?: boolean;
}

// A stretch of a clip that plays part of a skill's cast, when the clip is played by hand
export interface ClipSkill {
  skill: string;
  // Clip seconds the part plays: from `from` (inclusive) to `to` (exclusive)
  from: number;
  to: number;
  // Seconds of the skill's timeline at which the part begins
  offset: number;
  // Clip seconds per second of the skill's timeline
  speed: number;
}

export interface StateSkillsProps {
  // Root state of the character's animation graph -> the skill it casts
  byState: Readonly<Record<string, StateSkill>>;
  // Clip name -> the parts of skills it plays, for a clip played by hand (ClipPick)
  byClip?: Readonly<Record<string, readonly ClipSkill[]>>;
}

/**
 * Casts a skill while the character's animation graph plays one of its states (StateSkillSystem
 * reports it on the SkillCastComponent): for an action layer that is the graph itself, each
 * action a state (or a run of states, one per part) whose clock is the skill's. A clip played
 * by hand casts the skill whose part it plays, on the clip's clock.
 */
export class StateSkillsComponent extends Component {
  static componentName = 'StateSkills';

  byState: Readonly<Record<string, StateSkill>> = {};
  byClip: Readonly<Record<string, readonly ClipSkill[]>> = {};
  // What the graph played when last seen: its state, or the part of a hand-played clip
  played: string | undefined = undefined;
  // The cast that played, when it was one
  playedCast: string | undefined = undefined;
  // The graph of a clip played by hand, and its seeks when last seen
  sought: { graph: AnimGraphInstance; seeks: number } | undefined = undefined;

  constructor(props: StateSkillsProps) {
    super(StateSkillsComponent.componentName);
    this.byState = props.byState;
    this.byClip = props.byClip ?? {};
  }

  recreate(props: StateSkillsProps): void {
    this.reset();
    this.byState = props.byState;
    this.byClip = props.byClip ?? {};
  }

  reset(): void {
    super.reset();
    this.byState = {};
    this.byClip = {};
    this.played = undefined;
    this.playedCast = undefined;
    this.sought = undefined;
  }
}
